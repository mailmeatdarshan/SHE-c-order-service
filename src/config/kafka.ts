import config from "config";
import {
  Consumer,
  EachMessagePayload,
  Kafka,
  KafkaConfig,
  Producer,
} from "kafkajs";
import { handleProductUpdate } from "../productCache/handleProductUpdate";
import { MessageBroker } from "../types/broker";
import logger from "./logger";

export class KafkaBroker implements MessageBroker {
  private consumer: Consumer;
  private producer: Producer;

  constructor(clientId: string, brokers: string[]) {
    let kafkaConfig: KafkaConfig = { clientId, brokers };

    if (process.env.NODE_ENV === "production") {
      const username = config.has("kafka.sasl.username")
        ? config.get<string | null>("kafka.sasl.username")
        : null;
      const password = config.has("kafka.sasl.password")
        ? config.get<string | null>("kafka.sasl.password")
        : null;

      if (!username || !password) {
        throw new Error(
          "Kafka SASL credentials (kafka.sasl.username and kafka.sasl.password) must be configured in production",
        );
      }

      kafkaConfig = {
        ...kafkaConfig,
        ssl: true,
        connectionTimeout: 45000,
        sasl: {
          mechanism: "plain",
          username,
          password,
        },
      };
    }

    const kafka = new Kafka(kafkaConfig);
    this.consumer = kafka.consumer({ groupId: clientId });
    this.producer = kafka.producer();
  }

  /** Connect the Kafka consumer to configured brokers. */
  async connectConsumer() {
    await this.consumer.connect();
  }

  /** Disconnect the Kafka consumer gracefully. */
  async disconnectConsumer() {
    if (this.consumer) {
      await this.consumer.disconnect();
    }
  }

  /** Connect the Kafka producer to configured brokers. */
  async connectProducer() {
    await this.producer.connect();
  }

  /** Disconnect the Kafka producer gracefully. */
  async disconnectProducer() {
    if (this.producer) {
      await this.producer.disconnect();
    }
  }

  /** Publish an event message to a Kafka topic with an optional partition key. */
  async sendMessage(topic: string, message: string, key?: string) {
    try {
      await this.producer.send({
        topic,
        messages: [key ? { key, value: message } : { value: message }],
      });
    } catch (error) {
      logger.error("Failed to send message to Kafka", {
        topic,
        key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Subscribe to topics and process incoming domain events. */
  async consumeMessage(topics: string[], fromBeginning = false) {
    await this.consumer.subscribe({ topics, fromBeginning });

    await this.consumer.run({
      eachMessage: async ({
        topic,
        partition,
        message,
      }: EachMessagePayload) => {
        const value = message.value?.toString();
        if (!value) return;

        logger.info("Received Kafka message", {
          topic,
          partition,
          offset: message.offset,
        });

        const productTopic = config.has("kafka.topic")
          ? config.get<string>("kafka.topic")
          : "product";

        try {
          if (topic === productTopic) {
            await handleProductUpdate(value);
          }
        } catch (err) {
          logger.error("Failed to process Kafka message", {
            topic,
            partition,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    });
  }
}
