export function imageUrl(value: string): string | null {
  const source = value.trim();
  const url = URL.parse(source.startsWith("//") ? `https:${source}` : source);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      (url.hostname !== "zhimg.com" && !url.hostname.endsWith(".zhimg.com"))) return null;
  url.hash = "";
  return url.href;
}
