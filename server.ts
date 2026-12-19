import app from "./src/app";
import config from "config";
import { createMessageBroker } from "./src/common/factories/brokerFactory";
import connectDB from "./src/config/db";
import { CouponService } from "./src/coupon/couponService";
import logger from "./src/config/logger";
import { MessageBroker } from "./src/types/broker";

const startServer = async () => {
  const PORT = config.get<number>("server.port") || 5503;
  let broker: MessageBroker | null = null;

  try {
    await connectDB();
    try {
      const couponService = new CouponService();
      const seedResult = await couponService.ensureDefaults(true);
      if (seedResult.seeded > 0) {
        logger.info("Seeded default storefront coupons", {
          count: seedResult.seeded,
        });
      }
    } catch (seedErr) {
      logger.warn("Skipped automatic coupon seeding", {
        error: seedErr instanceof Error ? seedErr.message : String(seedErr),
      });
    }

    broker = createMessageBroker();
    await broker.connectProducer();
    await broker.connectConsumer();
    const productTopic = config.has("kafka.topic")
      ? config.get<string>("kafka.topic")
      : "product";
    await broker.consumeMessage([productTopic], false);
    logger.info("Kafka producer & consumer connected", {
      topics: [productTopic],
    });

    const server = app
      .listen(PORT, () => console.log(`Listening on port ${PORT}`))
      .on("error", (err) => {
        console.log("err", err.message);
        process.exit(1);
      });

    const shutdown = async () => {
      await Promise.allSettled([
        broker?.disconnectConsumer(),
        broker?.disconnectProducer(),
      ]);
      server.close(() => process.exit(0));
    };

    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
  } catch (err) {
    if (broker) {
      await Promise.allSettled([
        broker.disconnectConsumer(),
        broker.disconnectProducer(),
      ]);
    }
    logger.error("Error happened: ", err);
    process.exit(1);
  }
};

void startServer();

