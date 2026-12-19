import config from "config";
import mongoose from "mongoose";
import logger from "../config/logger";
import productCacheModel, {
  ProductCache,
  ProductPriceConfiguration,
} from "./productCacheModel";

interface CatalogProductResponse {
  _id?: string;
  name?: string;
  priceConfiguration?: ProductPriceConfiguration;
}

/** Resolve unit price from authoritative product priceConfiguration using selected options or packSize. */
export function resolveUnitPriceFromConfig(
  priceConfiguration: ProductPriceConfiguration,
  options: {
    packSize?: string;
    selectedConfiguration?: Record<string, string>;
  },
): { unitPrice?: number; resolvedPackSize?: string; error?: string } {
  const groups = Object.entries(priceConfiguration ?? {});
  if (groups.length === 0) {
    return { error: "Product has no price configuration" };
  }

  // If explicit multi-option configuration map is provided, sum exact option prices
  if (
    options.selectedConfiguration &&
    Object.keys(options.selectedConfiguration).length > 0
  ) {
    let total = 0;
    let baseLabel: string | undefined;

    for (const [groupName, chosenLabel] of Object.entries(
      options.selectedConfiguration,
    )) {
      if (!Object.prototype.hasOwnProperty.call(priceConfiguration, groupName)) {
        return { error: `Unknown price configuration group "${groupName}"` };
      }
      const group = priceConfiguration[groupName];
      if (
        !group ||
        !group.availableOptions ||
        !Object.prototype.hasOwnProperty.call(group.availableOptions, chosenLabel)
      ) {
        return {
          error: `Invalid option "${chosenLabel}" for "${groupName}"`,
        };
      }
      const optionPrice = group.availableOptions[chosenLabel];
      if (typeof optionPrice !== "number" || !Number.isFinite(optionPrice) || optionPrice < 0) {
        return {
          error: `Invalid option "${chosenLabel}" for "${groupName}"`,
        };
      }
      if (group.priceType === "base") {
        baseLabel = chosenLabel;
      }
      total += optionPrice;
    }

    const baseGroupEntry = groups.find(([, grp]) => grp.priceType === "base");
    if (baseGroupEntry && !baseLabel) {
      return { error: `Base option "${baseGroupEntry[0]}" must be selected` };
    }

    return { unitPrice: total, resolvedPackSize: baseLabel ?? options.packSize };
  }

  // Standard single-packSize resolution against the base pricing group
  const [, baseGroup] =
    groups.find(([, grp]) => grp.priceType === "base") ?? groups[0];
  const availableOptions = baseGroup?.availableOptions ?? {};
  const entries = Object.entries(availableOptions).filter(
    ([, val]) => typeof val === "number" && Number.isFinite(val) && val >= 0,
  );

  if (entries.length === 0) {
    return { error: "Product base price options are unavailable" };
  }

  if (options.packSize) {
    if (!Object.prototype.hasOwnProperty.call(availableOptions, options.packSize)) {
      return {
        error: `Invalid pack size "${options.packSize}" for product`,
      };
    }
    const matchedPrice = availableOptions[options.packSize];
    if (
      typeof matchedPrice !== "number" ||
      !Number.isFinite(matchedPrice) ||
      matchedPrice < 0
    ) {
      return {
        error: `Invalid pack size "${options.packSize}" for product`,
      };
    }
    return { unitPrice: matchedPrice, resolvedPackSize: options.packSize };
  }

  // Only auto-default if there is exactly one option; otherwise require packSize to prevent downgrade tampering
  if (entries.length === 1) {
    return { unitPrice: entries[0][1], resolvedPackSize: entries[0][0] };
  }

  return { error: "Pack size is required for multi-variant products" };
}

function hasUsableBasePriceOptions(
  priceConfiguration?: ProductPriceConfiguration,
): boolean {
  const groups = Object.values(priceConfiguration ?? {});
  if (groups.length === 0) return false;
  const baseGroup = groups.find((grp) => grp.priceType === "base") ?? groups[0];
  const opts = baseGroup?.availableOptions;
  if (!opts || typeof opts !== "object") return false;
  return Object.values(opts).some(
    (val) => typeof val === "number" && Number.isFinite(val) && val >= 0,
  );
}

export class ProductCacheService {
  /** Load products from local cache, with read-through fallback to catalog-service on miss or empty options. */
  async getProductsByIds(
    productIds: string[],
  ): Promise<Map<string, ProductCache>> {
    const uniqueIds = Array.from(new Set(productIds));
    const cachedDocs = await productCacheModel.find({
      productId: { $in: uniqueIds },
    });

    const result = new Map<string, ProductCache>();
    for (const doc of cachedDocs) {
      if (hasUsableBasePriceOptions(doc.priceConfiguration)) {
        result.set(doc.productId, doc);
      }
    }

    const missingIds = uniqueIds.filter((id) => !result.has(id));
    if (missingIds.length === 0) {
      return result;
    }

    const catalogUrl = config.has("catalog.url")
      ? config.get<string>("catalog.url")
      : "http://localhost:5002";

    await Promise.all(
      missingIds.map(async (productId) => {
        if (!mongoose.isValidObjectId(productId)) {
          return;
        }
        try {
          const res = await fetch(`${catalogUrl}/products/${productId}`, {
            signal: AbortSignal.timeout(3000),
          });
          if (!res.ok) return;

          const body = (await res.json()) as CatalogProductResponse;
          if (!body.priceConfiguration) return;

          const cached = await productCacheModel.findOneAndUpdate(
            { productId },
            {
              $set: {
                ...(body.name ? { name: body.name } : {}),
                priceConfiguration: body.priceConfiguration,
              },
            },
            { upsert: true, new: true },
          );
          if (cached) {
            result.set(productId, cached);
          }
        } catch (err) {
          logger.warn("Read-through catalog lookup failed on cache miss", {
            productId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );

    return result;
  }
}

