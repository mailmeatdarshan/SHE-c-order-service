import config from "config";
import { Logger } from "winston";
import { OrderEvents } from "./orderTypes";
import { MessageBroker } from "../types/broker";

/**
 * Publish an order lifecycle event to Kafka keyed by order ID.
 * Errors are logged rather than rethrown so transient broker hiccups never fail
 * an already-committed order or verified payment response.
 */
export async function publishOrderEventSafe(
  broker: MessageBroker,
  logger: Logger,
  eventType: OrderEvents,
  orderObj: Record<string, unknown>,
  customer: unknown,
): Promise<boolean> {
  const orderTopic = config.has("kafka.orderTopic")
    ? config.get<string>("kafka.orderTopic")
    : "order";
  const orderId = String(orderObj._id ?? "");

  try {
    await broker.sendMessage(
      orderTopic,
      JSON.stringify({
        event_type: eventType,
        data: { ...orderObj, customerId: customer },
      }),
      orderId || undefined,
    );
    return true;
  } catch (err) {
    logger.error("Failed to publish order event to Kafka", {
      eventType,
      orderTopic,
      orderId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
