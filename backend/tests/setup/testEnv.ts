import path from "node:path";
import { config } from "dotenv";

const envPath = path.resolve(process.cwd(), ".env.test");
config({ path: envPath });

process.env.NODE_ENV = "test";
