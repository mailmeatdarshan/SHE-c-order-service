import express from "express";
import { createMessageBroker } from "../common/factories/brokerFactory";
import logger from "../config/logger";
import { asyncWrapper } from "../utils";
import { ContactController } from "./contactController";

const router = express.Router();
const broker = createMessageBroker();
const contactController = new ContactController(broker, logger);

router.post("/", asyncWrapper(contactController.submit));

export default router;
