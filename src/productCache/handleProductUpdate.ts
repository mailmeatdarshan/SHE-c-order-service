import logger from "../config/logger";
import productCacheModel, {
  ProductPriceConfiguration,
} from "./productCacheModel";

interface ProductEventPayload {
  event_type?: string;
  data?: {
    id?: string;
    name?: string;
    priceConfiguration?: ProductPriceConfiguration;
  };
}

/** Sync product pricing cache (upsert/delete) from catalog-service Kafka events. */
export async function handleProductUpdate(rawValue: string): Promise<void> {
  let parsed: ProductEventPayload;
  try {
    parsed = JSON.parse(rawValue) as ProductEventPayload;
  } catch (err) {
    logger.warn("Skipping invalid JSON message on product topic", { err });
    return;
  }

  const eventType = parsed.event_type;
  const productId = parsed.data?.id ? String(parsed.data.id) : "";

  if (!productId) {
    logger.debug("Ignoring product event without product ID", { eventType });
    return;
  }

  if (eventType === "PRODUCT_DELETE") {
    await productCacheModel.deleteOne({ productId });
    logger.info("Removed deleted product from order-service cache", {
      eventType,
      productId,
    });
    return;
  }

  const priceConfiguration = parsed.data?.priceConfiguration;
  if (
    !priceConfiguration ||
    (eventType !== "PRODUCT_CREATE" && eventType !== "PRODUCT_UPDATE")
  ) {
    logger.debug("Ignoring unrelated product event", { eventType, productId });
    return;
  }

  // Do not overwrite cache with an empty/unserialized priceConfiguration map
  const groups = Object.values(priceConfiguration);
  const baseGroup = groups.find((g) => g?.priceType === "base") ?? groups[0];
  const hasOptions =
    baseGroup?.availableOptions &&
    Object.values(baseGroup.availableOptions).some(
      (v) => typeof v === "number" && Number.isFinite(v) && v >= 0,
    );
  if (!hasOptions) {
    logger.warn(
      "Skipping product event with empty/invalid base price options",
      { eventType, productId },
    );
    return;
  }

  const updateFields: {
    priceConfiguration: ProductPriceConfiguration;
    name?: string;
  } = { priceConfiguration };

  if (typeof parsed.data?.name === "string" && parsed.data.name.trim()) {
    updateFields.name = parsed.data.name.trim();
  }

  await productCacheModel.findOneAndUpdate(
    { productId },
    { $set: updateFields },
    { upsert: true, new: true },
  );

  logger.info("Synced product price configuration to order-service cache", {
    eventType,
    productId,
  });
}
