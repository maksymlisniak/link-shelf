import { Hono } from "hono";
// import { protectStaging } from "./middleware/auth";
const app = new Hono();

app.get("/api/health", (c) => c.json("Healthy"));

export default app;
