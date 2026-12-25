import { kxmdCanonicalJson, type JsonValue } from "./project-config.ts";
import { kxmdSha256 } from "./engine-plan.ts";

export function gateDefinitionHash(id: string, definition: JsonValue): string {
  return kxmdSha256(kxmdCanonicalJson({ id, ...(definition as object) } as JsonValue));
}

export function gateRegistryHash(registryValue: JsonValue): string {
  return kxmdSha256(kxmdCanonicalJson(registryValue));
}
