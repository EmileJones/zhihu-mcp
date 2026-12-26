import { imageDomain } from "../constant/site.js";

export function imageUrl(value: string): string | null {
  const source = value.trim();
  const url = URL.parse(source.startsWith("//") ? `https:${source}` : source);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      (url.hostname !== imageDomain && !url.hostname.endsWith(`.${imageDomain}`))) return null;
  url.hash = "";
  return url.href;
}
