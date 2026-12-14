import { createFileRoute, redirect } from "@tanstack/react-router";

import { CookhousePage } from "../cookhouse/connection/CookhousePage";

export const Route = createFileRoute("/kitchen")({
  beforeLoad: ({ context }) => {
    const { status } = context.authGateState;
    if (status !== "authenticated" && status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: CookhousePage,
});
