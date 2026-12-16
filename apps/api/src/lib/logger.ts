import pino from "pino";
import { env } from "../config/env";

export const logger = pino({
  level: env.logLevel,
  redact: {
    paths: [
      "password",
      "passwordHash",
      "token",
      "jwtSecret",
      "sessionSecret",
      "*.password",
      "*.passwordHash",
      "*.token",
      "req.headers.authorization",
      "req.headers.cookie",
    ],
    remove: true,
  },
});
