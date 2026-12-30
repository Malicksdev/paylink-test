import { createApp } from "./app.js";

const PORT = 8000;
// The test secret is the default so the API starts with no setup. A real
// deployment must set PAYLINK_SECRET.
const secret = process.env.PAYLINK_SECRET || "paylink_test_secret";

createApp(secret).listen(PORT, (error) => {
  if (error) throw error; // for example, port 8000 is already in use
  console.log(`PayLink API running on http://localhost:${PORT}`);
});
