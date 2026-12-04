/** pnpm --filter @eunomia/api public-openapi: writes docs/public-api.openapi.json. */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { publicOpenApi } from "../routes/public-api-spec.js";

const target = resolve(import.meta.dirname, "../../../../docs/public-api.openapi.json");
writeFileSync(target, `${JSON.stringify(publicOpenApi(), null, 2)}\n`);
console.log(`Wrote ${target}`);
