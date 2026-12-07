// The sign-in endpoints, one group per file under src/auth/handlers. The
// verification-code rules they share are in src/auth/verificationCode.js.
export { status } from "../auth/handlers/status.js";
export { setup } from "../auth/handlers/setup.js";
export { login, logout, logoutAll } from "../auth/handlers/login.js";
export { verifyEmail, resendCode } from "../auth/handlers/verify.js";
export { forgotPassword, resetPassword } from "../auth/handlers/password.js";
export { signup } from "../auth/handlers/signup.js";
