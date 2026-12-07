import { Address4, Address6 } from "ip-address";

export class InvalidPublicUrlError extends Error {}

export function parsePublicUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InvalidPublicUrlError("Invalid link URL");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const address =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const localName =
    !host.includes(".") ||
    ["localhost", "local", "internal", "invalid", "test"].some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    );
  const ipv4 = Address4.isValid(address);
  const ipv6 = Address6.isValid(address);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    (ipv4
      ? !new Address4(address).isGlobal()
      : ipv6
        ? !new Address6(address).isGlobal()
        : localName)
  ) {
    throw new InvalidPublicUrlError("Please enter a public HTTP or HTTPS URL.");
  }
  return url;
}
