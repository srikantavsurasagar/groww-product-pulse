import { hashPassword } from "../src/auth.mjs";

const password = process.argv[2];
if (!password) {
  console.error("Usage: npm run auth:hash -- <password>");
  console.error("Copy the printed hash into APP_ADMIN_PASSWORD_HASH (or a passwordHash in APP_USERS_JSON).");
  process.exit(1);
}
console.log(hashPassword(password));
