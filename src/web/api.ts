export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  } catch {
    throw new ApiError("Spritely's server isn't running. Start it and try again.", 0);
  }
  if (response.ok) return response;
  const error = await response.json().catch(() => undefined);
  throw new ApiError(error?.error ?? `The server answered ${response.status}`, response.status);
};

const json = async <T>(method: string, path: string, body?: unknown): Promise<T> => (await call(method, path, body)).json();
export const get = <T>(path: string) => json<T>("GET", path);
export const post = <T = unknown>(path: string, body: unknown = {}) => json<T>("POST", path, body);
export const patch = <T = unknown>(path: string, body: unknown) => json<T>("PATCH", path, body);
export const put = <T = unknown>(path: string, body: unknown) => json<T>("PUT", path, body);
export const del = <T = unknown>(path: string) => json<T>("DELETE", path);

/** Asks for a file and hands it to the browser's downloads. Returns its name and how many files are in it. */
export const download = async (path: string, body: unknown): Promise<{ name: string; files: number }> => {
  const response = await call("POST", path, body);
  const name = decodeURIComponent(response.headers.get("x-file-name") ?? "export.zip");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { name, files: Number(response.headers.get("x-file-count") ?? 1) };
};
