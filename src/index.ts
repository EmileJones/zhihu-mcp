import { runCli } from "./app/index.js";

runCli(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`zhihu-search: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
