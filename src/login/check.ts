import { BrowserSession } from "../browser/session.js";
import { getConfig } from "../config/index.js";
import { BrowserZhihuClient } from "../zhihu/browser-client.js";
import { loginCheckFailure, type LoginStatusResult } from "../zhihu/operations/login-status.js";

async function check(): Promise<LoginStatusResult> {
  const config = getConfig();
  const browser = await BrowserSession.launch(config.browser.storageStatePath, config.browser.headed);
  const client = new BrowserZhihuClient(browser, config);
  try {
    return await client.checkLogin();
  } finally {
    await Promise.allSettled([client.close(), browser.close()]);
  }
}

const result = await check().catch(loginCheckFailure);
console.log(JSON.stringify(result));
process.exitCode = result.status === "logged_in" ? 0 : 1;
