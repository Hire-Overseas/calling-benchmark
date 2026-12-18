import type { CallingProvider, ProviderName } from "../types.js";
import { HumanCallsProvider } from "./humancalls.js";
import { MockProvider } from "./mock.js";
import { VapiProvider } from "./vapi.js";

export { HumanCallsProvider } from "./humancalls.js";
export { MockProvider } from "./mock.js";
export { VapiProvider } from "./vapi.js";

export function createProviderFromEnv(
  providerName: ProviderName,
  env: NodeJS.ProcessEnv = process.env
): CallingProvider {
  switch (providerName) {
    case "mock":
      return new MockProvider();
    case "humancalls":
      return new HumanCallsProvider({
        apiKey: env.HUMANCALLS_API_KEY ?? "",
        baseUrl: env.HUMANCALLS_BASE_URL || undefined,
      });
    case "vapi":
      return new VapiProvider({
        apiKey: env.VAPI_API_KEY ?? "",
        assistantId: env.VAPI_ASSISTANT_ID ?? "",
        phoneNumberId: env.VAPI_PHONE_NUMBER_ID ?? "",
        baseUrl: env.VAPI_BASE_URL || undefined,
      });
  }
}
