import { afterEach, describe, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import {
  resetEmailConfiguration,
  sendCashierInvitationEmail,
  sendResetEmail,
  sendVerificationEmail,
} from "@/lib/recovery-email";

describe("Gmail SMTP (Nodemailer) email delivery", () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    vi.restoreAllMocks();
  });

  it("requires both GMAIL_USER and GMAIL_APP_PASSWORD", () => {
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    expect(resetEmailConfiguration("https://pos.example.com")).toBeNull();

    process.env.GMAIL_USER = "store@gmail.com";
    expect(resetEmailConfiguration("https://pos.example.com")).toBeNull();

    process.env.GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
    const cfg = resetEmailConfiguration("https://pos.example.com");
    expect(cfg).toEqual({
      provider: "gmail",
      user: "store@gmail.com",
      pass: "abcd efgh ijkl mnop",
      origin: "https://pos.example.com",
    });
  });

  it("configures Nodemailer with smtp.gmail.com port 465 secure TLS and sends verification, invitation, and reset emails without EmailJS branding", async () => {
    const sendMailMock = vi.fn().mockResolvedValue({ messageId: "msg-1" });
    const createTransportSpy = vi
      .spyOn(nodemailer, "createTransport")
      .mockReturnValue({ sendMail: sendMailMock } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const cfg = {
      provider: "gmail" as const,
      user: "store@gmail.com",
      pass: "secret-app-password",
      origin: "https://charlotte-esthy-pos.vercel.app",
    };

    const verifyRes = await sendVerificationEmail(cfg, "owner@example.com", "tok123", "Esther", "Esthy Boutique");
    expect(verifyRes.ok).toBe(true);

    const inviteRes = await sendCashierInvitationEmail(
      cfg,
      "cashier@example.com",
      "inv456",
      "Jane Doe",
      "Esthy Boutique",
      "cashier",
      "TempPass#1",
      { role: "manager", name: "Mary", email: "mary@example.com" },
    );
    expect(inviteRes.ok).toBe(true);

    const resetRes = await sendResetEmail(cfg, "user@example.com", "rst789");
    expect(resetRes.ok).toBe(true);

    expect(createTransportSpy).toHaveBeenCalledTimes(3);
    expect(createTransportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        auth: { user: "store@gmail.com", pass: "secret-app-password" },
      }),
    );

    expect(sendMailMock).toHaveBeenCalledTimes(3);
    for (const call of sendMailMock.mock.calls) {
      const mail = call[0] as { html: string; from: string; to: string };
      expect(mail.html.toLowerCase()).not.toContain("emailjs");
    }
    expect((sendMailMock.mock.calls[1][0] as { html: string }).html).toContain("Jane Doe");
    expect((sendMailMock.mock.calls[1][0] as { html: string }).html).toContain("TempPass#1");
    expect((sendMailMock.mock.calls[2][0] as { html: string }).html).toContain("/reset-password?token=rst789");
  });

  it("handles SMTP errors gracefully without throwing or leaking credentials", async () => {
    const sendMailMock = vi.fn().mockRejectedValue(Object.assign(new Error("Invalid login: secret-app-password"), { code: "EAUTH", responseCode: 535 }));
    vi.spyOn(nodemailer, "createTransport").mockReturnValue({ sendMail: sendMailMock } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const cfg = {
      provider: "gmail" as const,
      user: "store@gmail.com",
      pass: "secret-app-password",
      origin: "https://charlotte-esthy-pos.vercel.app",
    };

    const res = await sendResetEmail(cfg, "user@example.com", "rst789");
    expect(res.ok).toBe(false);
    expect(res.error).toBe("Gmail SMTP authentication failed. Check GMAIL_USER and GMAIL_APP_PASSWORD.");
    expect(res.error).not.toContain("secret-app-password");
  });
});
