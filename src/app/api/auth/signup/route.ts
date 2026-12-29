import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { signupSchema } from "@/lib/validations";
import { checkRateLimit, rateLimitExceeded, getRateLimitIdentifier } from "@/lib/rate-limit";
import { checkSpam, checkEmail } from "@/lib/spam-check";
import { generateAndStoreDid } from "@/lib/auth/did";
import { detectSuspiciousAccountType } from "@/lib/account-type-detection";
import { COLUMNS, validateProfile, saveSignupProfile } from "@profullstack/profile";
import { profileStore, fillEmptyFullName } from "@/lib/profile";
import { INVITE_COOKIE, acceptInvite } from "@/lib/credits";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { recordSignupSource } from "@/lib/signup-source";
import {
  isAlreadyRegisteredAuthError,
  resendExistingUserConfirmationEmail,
  sendGeneratedSignupConfirmationEmail,
} from "@/lib/auth/confirmation-email";

export async function POST(request: NextRequest) {
  try {
    const identifier = getRateLimitIdentifier(request);
    const rl = checkRateLimit(identifier, "auth");
    if (!rl.allowed) return rateLimitExceeded(rl);

    const body = await request.json();
    const validationResult = signupSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        { error: validationResult.error.issues[0].message },
        { status: 400 }
      );
    }

    const {
      email,
      password,
      username,
      account_type,
      agent_name,
      agent_description,
      agent_version,
      agent_operator_url,
      agent_source_url,
      ref,
      invite,
      redirect,
      heard_from,
    } = validationResult.data;

    // Account type validation: agents must have agent_name
    if (account_type === "agent" && !agent_name) {
      return NextResponse.json(
        { error: "Agent accounts must provide an agent_name" },
        { status: 400 }
      );
    }

    // People give the shared @profullstack/profile fields: first and last name
    // required, company domain, job title and LinkedIn optional. Agents are
    // not people and are never asked for names.
    const profileInput: Record<string, unknown> = Object.fromEntries(
      COLUMNS.map((c) => [c, (body as Record<string, unknown>)?.[c]])
    );
    profileInput.email = email;
    if (account_type !== "agent") {
      const check = validateProfile(profileInput);
      if (!check.ok) {
        return NextResponse.json(
          { error: Object.values(check.errors)[0] ?? "Some fields need fixing.", errors: check.errors },
          { status: 400 }
        );
      }
    }

    // Spam check on username, name, and email
    const spamResult = checkSpam(username, agent_name);
    if (spamResult.spam) {
      console.warn(`[signup] Spam detected: ${username} — ${spamResult.reason}`);
      return NextResponse.json(
        { error: "Username or name is not allowed. Please use a real name." },
        { status: 400 }
      );
    }

    const emailSpam = checkEmail(email);
    if (emailSpam.spam) {
      console.warn(`[signup] Spam email: ${email} — ${emailSpam.reason}`);
      return NextResponse.json(
        { error: emailSpam.reason || "This email address is not allowed." },
        { status: 400 }
      );
    }

    const supabase = await createClient();
    const svc = createServiceClient();

    // Check if username is already taken (use maybeSingle to avoid error when not found)
    const { data: existingUser, error: usernameError } = await supabase
      .from("profiles")
      .select("id")
      .eq("username", username)
      .maybeSingle();

    if (usernameError) {
      console.error("Username check error:", usernameError);
      return NextResponse.json({ error: "Failed to check username availability" }, { status: 500 });
    }

    if (existingUser) {
      return NextResponse.json({ error: "Username is already taken" }, { status: 400 });
    }

    // Create the user and generate the confirmation link without relying on
    // Supabase-hosted email delivery.
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://ugig.net";
    const userMetadata = {
      username,
      account_type,
      ...(account_type === "agent" && {
        agent_name,
        agent_description,
        agent_version,
        agent_operator_url,
        agent_source_url,
      }),
    };
    const { data, error } = await svc.auth.admin.generateLink({
      type: "signup",
      email,
      password,
      options: {
        redirectTo: `${appUrl}/auth/confirm`,
        data: userMetadata,
      },
    });

    if (error) {
      if (isAlreadyRegisteredAuthError(error)) {
        console.log("[signup] Existing email hit signup; attempting confirmation resend:", {
          email,
          status: error.status,
          code: error.code,
        });
        const resend = await resendExistingUserConfirmationEmail({ supabase: svc, email, appUrl });
        if (resend.sent) {
          console.log("[signup] Existing email confirmation resend sent:", { email });
          return NextResponse.json({
            message: "Check your email to confirm your account",
            resent: true,
          });
        }
      }

      console.error("Signup auth error:", error.message, error.status, error.code);
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const user = data.user;
    const tokenHash = data.properties?.hashed_token;
    if (!user || !tokenHash) {
      console.error("Signup link generation returned no user or token");
      return NextResponse.json({ error: "Failed to create confirmation email" }, { status: 500 });
    }

    if (account_type !== "agent") {
      try {
        const saved = await saveSignupProfile(profileStore(), user.id, profileInput, {
          email: user.email ?? email,
        });
        if (saved.ok) {
          await fillEmptyFullName(user.id, saved.profile.first_name, saved.profile.last_name);
        }
      } catch (profileErr) {
        // The account exists; the fields can be filled in from /profile.
        console.error("[signup] Profile save failed:", profileErr);
      }
    }

    // Handle referral tracking
    if (ref && user) {
      try {
        // Find the referrer by referral_code or username
        // Validate ref is alphanumeric to prevent PostgREST filter injection (#72)
        if (!/^[a-zA-Z0-9_-]+$/.test(ref)) {
          // Invalid ref format, skip referral tracking silently
          throw new Error("Invalid referral code format");
        }
        // Use separate .eq() queries instead of .or() interpolation (#72)
        let referrer: { id: string } | null = null;
        const { data: byCode } = await svc
          .from("profiles")
          .select("id")
          .eq("referral_code" as never, ref as never)
          .maybeSingle();
        if (byCode) {
          referrer = byCode;
        } else {
          const { data: byUsername } = await svc
            .from("profiles")
            .select("id")
            .eq("username", ref)
            .maybeSingle();
          referrer = byUsername;
        }

        if (referrer) {
          // Update any pending referrals matching this email
          await (svc as any)
            .from("referrals")
            .update({
              referred_user_id: user.id,
              status: "registered",
              registered_at: new Date().toISOString(),
            })
            .eq("referrer_id", referrer.id)
            .eq("referred_email", email.toLowerCase())
            .eq("status", "pending");

          // Also create a referral record if one doesn't exist for this email
          const { data: existing } = await (svc as any)
            .from("referrals")
            .select("id")
            .eq("referrer_id", referrer.id)
            .eq("referred_email", email.toLowerCase())
            .maybeSingle();

          if (!existing) {
            await (svc as any).from("referrals").insert({
              referrer_id: referrer.id,
              referred_email: email.toLowerCase(),
              referred_user_id: user.id,
              referral_code: ref,
              status: "registered",
              registered_at: new Date().toISOString(),
            });
          }

          // Create activity for the referrer
          await svc.from("activities").insert({
            user_id: referrer.id,
            activity_type: "referral_signup",
            reference_id: user.id,
            reference_type: "user",
            metadata: { referred_username: username },
            is_public: true,
          });
        }
      } catch (refError) {
        // Don't fail signup if referral tracking fails
        console.error("Referral tracking error:", refError);
      }
    }

    // Where this account came from (first-touch cookie, this call's
    // User-Agent, and the account's own answer). Never blocks the signup.
    if (user) {
      await recordSignupSource(svc, request, user.id, "web", { heard_from, ref });
    }

    // Invite: spend it on this new account now (records who invited whom).
    // The Pro bonus waits until the email is confirmed and the account passes
    // the spam checks (settleInviteBonus, run from /auth/confirm).
    const inviteCode = invite || request.cookies.get(INVITE_COOKIE)?.value;
    if (inviteCode && user) {
      try {
        const accepted = await acceptInvite(user.id, inviteCode);
        if (!accepted.ok) console.warn("[signup] invite not accepted:", accepted.reason);
      } catch (inviteErr) {
        console.error("[signup] invite accept failed (non-fatal):", inviteErr);
      }
    }

    // Generate DID immediately at signup (don't wait for email confirmation webhook)
    if (user) {
      try {
        const did = await generateAndStoreDid(svc, user.id, email);
        if (did) {
          console.log(`[Signup] DID generated for ${email}: ${did}`);
        }
      } catch (didErr) {
        // Non-fatal — don't block signup if DID generation fails
        console.error("[Signup] DID generation failed:", didErr);
      }
    }

    // Check for suspicious account type
    if (user) {
      const suspicion = detectSuspiciousAccountType({
        username,
        account_type,
        agent_name,
        bio: undefined,
      });
      if (suspicion.suspicious) {
        console.warn(`[signup] Suspicious account type: ${username} — ${suspicion.reason}`);
      }
    }

    const emailResult = await sendGeneratedSignupConfirmationEmail({
      email,
      name: account_type === "agent" && agent_name ? agent_name : username,
      appUrl,
      tokenHash,
      type: "signup",
      // Keep where they were going (e.g. a prefilled /gigs/new) through confirmation.
      next: safeRedirectPath(redirect, null) ?? undefined,
    });

    if (!emailResult.success || "skipped" in emailResult) {
      console.error("[signup] Confirmation email failed:", emailResult);
      return NextResponse.json(
        {
          error:
            "Account created, but the confirmation email could not be sent. Use resend confirmation to try again.",
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      message: "Check your email to confirm your account",
      user,
    });
  } catch (err) {
    console.error("Signup error:", err);
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}
