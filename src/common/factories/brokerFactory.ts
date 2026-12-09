import config from "config";
import { KafkaBroker } from "../../config/kafka";
import { MessageBroker } from "../../types/broker";

let broker: MessageBroker | null = null;

/** Return a shared singleton Kafka consumer broker for order-service. */
export const createMessageBroker = (): MessageBroker => {
  if (!broker) {
    const brokers = config.has("kafka.brokers")
      ? config.get<string[]>("kafka.brokers")
      : ["localhost:9092"];
    broker = new KafkaBroker("order-service", brokers);
  }
  return broker;
};
