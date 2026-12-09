import logger from "../config/logger";
import productCacheModel from "./productCacheModel";

interface ProductEventPayload {
  event_type?: string;
  data?: {
    id?: string;
    priceConfiguration?: Record<string, unknown>;
  };
}

/** Upsert cached product pricing in MongoDB from catalog-service Kafka events. */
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
  const priceConfiguration = parsed.data?.priceConfiguration;

  if (
    !productId ||
    !priceConfiguration ||
    (eventType !== "PRODUCT_CREATE" && eventType !== "PRODUCT_UPDATE")
  ) {
    logger.debug("Ignoring unrelated product event", { eventType, productId });
    return;
  }

  await productCacheModel.findOneAndUpdate(
    { productId },
    { $set: { priceConfiguration } },
    { upsert: true, new: true },
  );

  logger.info("Synced product price configuration to order-service cache", {
    eventType,
    productId,
  });
}
