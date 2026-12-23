export const SECRET_MASK = "••••";

export function maskUrlQuery(url: string): string {
  return url.replace(/([?&][^=&#]*=)[^&#]*/g, `$1${SECRET_MASK}`);
}
