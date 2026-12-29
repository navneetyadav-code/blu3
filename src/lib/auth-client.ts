import { createAuthClient } from "better-auth/react";
import { anonymousClient } from "better-auth/client/plugins";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export const authClient = createAuthClient({
  baseURL: `${API_URL}/api/auth`,
  plugins: [anonymousClient()],
  fetchOptions: {
    credentials: "include",
    retry: { type: "linear", attempts: 2, delay: 400 },
  },
});
