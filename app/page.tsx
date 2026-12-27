import { connection } from "next/server";
import App from "./ui/App";

/** Rendered per request so the Content-Security-Policy nonce from proxy.ts reaches Next's scripts. */
export default async function Page() {
  await connection();
  return <App />;
}
