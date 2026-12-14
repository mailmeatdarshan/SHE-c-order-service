import fs from "node:fs";
import path from "node:path";
import config from "config";
import {
  Consumer,
  EachMessagePayload,
  Kafka,
  KafkaConfig,
  Producer,
  SASLOptions,
} from "kafkajs";
import { handleProductUpdate } from "../productCache/handleProductUpdate";
import { MessageBroker } from "../types/broker";
import logger from "./logger";

/** Build SSL options from inline PEM, explicit path, ./certs/ca.pem, or system CAs. */
function resolveKafkaSsl(): KafkaConfig["ssl"] {
  const inlineCa = config.has("kafka.ssl.ca")
    ? config.get<string | null>("kafka.ssl.ca")?.trim()
    : null;
  if (inlineCa) {
    return {
      rejectUnauthorized: true,
      ca: [inlineCa.replace(/\\n/g, "\n")],
    };
  }

  const explicitCaPath = config.has("kafka.ssl.caPath")
    ? config.get<string | null>("kafka.ssl.caPath")?.trim()
    : null;
  if (explicitCaPath) {
    const resolved = path.resolve(explicitCaPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Kafka CA certificate not found at ${resolved}`);
    }
    return {
      rejectUnauthorized: true,
      ca: [fs.readFileSync(resolved, "utf-8")],
    };
  }

  const defaultCaPath = path.resolve(process.cwd(), "certs/ca.pem");
  if (fs.existsSync(defaultCaPath)) {
    return {
      rejectUnauthorized: true,
      ca: [fs.readFileSync(defaultCaPath, "utf-8")],
    };
  }

  return true;
}

function resolveKafkaSasl(): SASLOptions {
  const username = config.has("kafka.sasl.username")
    ? config.get<string | null>("kafka.sasl.username")?.trim()
    : null;
  const password = config.has("kafka.sasl.password")
    ? config.get<string | null>("kafka.sasl.password")?.trim()
    : null;

  if (!username || !password) {
    throw new Error(
      "Kafka SASL credentials (kafka.sasl.username and kafka.sasl.password) must be configured in production",
    );
  }

  const rawMechanism = config.has("kafka.sasl.mechanism")
    ? config.get<string | null>("kafka.sasl.mechanism")?.trim().toLowerCase()
    : null;
  const mechanism = rawMechanism || "scram-sha-256";

  switch (mechanism) {
    case "plain":
      return { mechanism: "plain", username, password };
    case "scram-sha-256":
      return { mechanism: "scram-sha-256", username, password };
    case "scram-sha-512":
      return { mechanism: "scram-sha-512", username, password };
    default:
      throw new Error(`Unsupported Kafka SASL mechanism: ${mechanism}`);
  }
}

export class KafkaBroker implements MessageBroker {
  private consumer: Consumer;
  private producer: Producer;

  constructor(clientId: string, brokers: string[]) {
    let kafkaConfig: KafkaConfig = { clientId, brokers };

    if (process.env.NODE_ENV === "production") {
      kafkaConfig = {
        ...kafkaConfig,
        ssl: resolveKafkaSsl(),
        connectionTimeout: 45000,
        sasl: resolveKafkaSasl(),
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
