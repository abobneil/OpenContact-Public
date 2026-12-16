import { broadcastResponseToMainFrame } from "@azure/msal-browser/redirect-bridge";
broadcastResponseToMainFrame().catch(() => {
  document.body.textContent =
    "Close this window and restart Microsoft sign-in from OpenContact.";
});
