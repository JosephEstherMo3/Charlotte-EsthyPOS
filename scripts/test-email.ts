import "dotenv/config";
import { resetEmailConfiguration, sendCashierInvitationEmail } from "@/lib/recovery-email";

async function main() {
  const targetEmail = process.argv[2]?.trim();

  if (!targetEmail) {
    console.log("Usage: npx tsx scripts/test-email.ts <your-email@example.com>");
    process.exit(1);
  }

  const config = resetEmailConfiguration();
  if (!config) {
    console.error("No email provider configured!");
    console.log("\nPlease add your Gmail SMTP credentials to your .env / .env.local file:");
    console.log("GMAIL_USER=your-store-gmail@gmail.com");
    console.log("GMAIL_APP_PASSWORD=your-16-char-app-password");
    process.exit(1);
  }

  console.log(`Testing email delivery using provider: ${config.provider}`);
  if (config.provider === "gmail") {
    console.log(`   SMTP Host: smtp.gmail.com:465 (TLS)`);
    console.log(`   Sender: ${config.user}`);
  }
  console.log(`\nSending test cashier invitation to: ${targetEmail}...`);

  const mockToken = "test_invite_token_1234567890123456789012345678";
  const result = await sendCashierInvitationEmail(
    config,
    targetEmail,
    mockToken,
    "Jane Cashier",
    "Charlotte Esthy Boutique",
    "cashier",
  );

  if (result.ok) {
    console.log("Invitation email sent successfully! Check your inbox.");
  } else {
    console.error("Failed to send invitation email.");
    console.error(`   Error details: ${result.error}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Unexpected error:", err instanceof Error ? err.message : "Unknown error");
  process.exit(1);
});
