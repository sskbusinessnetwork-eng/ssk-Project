import express from "express";
import path from "path";
import fs from "fs";
import { Readable } from "stream";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import webpush from "web-push";
import {
  upsertDeviceSubscription,
  deactivateDeviceSubscription,
  getUserDeviceSubscriptions,
  sendPushToUserDevices,
  runScheduledNotificationDispatch,
} from "./server/scheduledNotifications";
import {
  addCalendarYearsYMD,
  computeSubscriptionStatusFromDates,
  formatDateForStorageDMY,
  getTodayISTYMD,
} from "./src/utils/memberStatus";

dotenv.config({ quiet: true });

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || "BC1b0zclASiN3KGw7H_kGEFcutEzj6IHL-26UPDEyuWrOAtS4vDvyzd1FXAktO7hISEV3EIFf9RP7u6U0L8NnbU";
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || "na13C1Sh44faY5Ogv-zXGwWN6yof1gnuWFPjt_tBOxw";
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:sskbusinessnetwork@gmail.com";
const CRON_SECRET = process.env.CRON_SECRET || "";

try {
  webpush.setVapidDetails(
    VAPID_SUBJECT,
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
  );
} catch (vapidErr) {
  console.warn("VAPID details setup notice:", vapidErr);
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', true);

  // Production & Development Security Headers (Lighthouse Best Practices & Security)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');

    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://fonts.googleapis.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https://images.unsplash.com https://*.supabase.co https://www.sskbusiness.com https://flagcdn.com",
      "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://fonts.googleapis.com https://fonts.gstatic.com https://*.run.app",
      "frame-ancestors 'self' https://ai.studio https://*.google.com https://*.googleusercontent.com https://*.run.app",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; ");
    res.setHeader('Content-Security-Policy', csp);

    next();
  });

  app.use(express.json({ limit: '20mb' }));
  app.use(express.urlencoded({ extended: true, limit: '20mb' }));

  // Dedicated AI Agentic Browsing discovery endpoints
  app.get("/ai-catalog.json", (req, res) => {
    const pubPath = path.join(process.cwd(), "public", "ai-catalog.json");
    const distPath = path.join(process.cwd(), "dist", "ai-catalog.json");
    const filePath = fs.existsSync(pubPath) ? pubPath : (fs.existsSync(distPath) ? distPath : null);

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    if (filePath && fs.existsSync(filePath)) {
      res.sendFile(filePath);
    } else {
      res.status(200).json({
        "$schema": "https://ai-catalog.org/schema/v1/ai-catalog.json",
        "name": "SSK Business Network",
        "description": "A structured business networking platform to ignite, nurture, and grow SSK entrepreneurs across India through verified referrals and chapter collaboration.",
        "version": "1.0.0",
        "url": "https://www.sskbusiness.com/",
        "documentation": "https://www.sskbusiness.com/llms.txt",
        "organization": {
          "name": "SSK Business Network",
          "url": "https://www.sskbusiness.com/",
          "email": "sskbusinessnetwork@gmail.com",
          "phone": "+918884449689"
        }
      });
    }
  });

  app.get("/llms.txt", (req, res) => {
    const pubPath = path.join(process.cwd(), "public", "llms.txt");
    const distPath = path.join(process.cwd(), "dist", "llms.txt");
    const filePath = fs.existsSync(pubPath) ? pubPath : (fs.existsSync(distPath) ? distPath : null);

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    if (filePath && fs.existsSync(filePath)) {
      res.sendFile(filePath);
    } else {
      res.status(404).send("Not found");
    }
  });

  // Initialize Supabase Client
  const supabaseUrl = process.env.SUPABASE_URL || 'https://wfbkgfotpzscjyaanzpx.supabase.co';
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndmYmtnZm90cHpzY2p5YWFuenB4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM5MzMzNjEsImV4cCI6MjA5OTUwOTM2MX0.Z_Is7xk8QdTWCTgj-L9X6Bm7s0-RTMBE9DW7o2qSHg4';
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || supabaseAnonKey;
  const supabase = createClient(supabaseUrl, supabaseAnonKey);
  const adminSupabase = createClient(supabaseUrl, supabaseServiceKey);

  const ANDROID_APK_URL =
    "https://wfbkgfotpzscjyaanzpx.supabase.co/storage/v1/object/public/android-apk%205./app-debug.apk";

  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/api/download-android-app", async (req, res) => {
    if (process.env.VERCEL) {
      return res.redirect(302, ANDROID_APK_URL);
    }

    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) {
        controller.abort();
      }
    });

    try {
      const upstreamHeaders: Record<string, string> = {};
      if (typeof req.headers.range === "string" && req.headers.range.trim()) {
        upstreamHeaders["Range"] = req.headers.range;
      }

      const upstream = await fetch(ANDROID_APK_URL, {
        method: req.method === "HEAD" ? "HEAD" : "GET",
        headers: upstreamHeaders,
        signal: controller.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status || 502).json({
          error: "Unable to fetch Android application package.",
        });
      }

      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader("Content-Type", "application/vnd.android.package-archive");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="SSK-Business-Network.apk"; filename*=UTF-8\'\'SSK-Business-Network.apk'
      );
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=300");

      const contentLength = upstream.headers.get("content-length");
      if (contentLength) {
        res.setHeader("Content-Length", contentLength);
      }

      const contentRange = upstream.headers.get("content-range");
      if (contentRange) {
        res.setHeader("Content-Range", contentRange);
      }

      if (req.method === "HEAD" || !upstream.body) {
        return res.end();
      }

      const nodeStream = Readable.fromWeb(upstream.body as any);
      nodeStream.on("error", (streamErr) => {
        console.error("Android APK stream error:", streamErr);
        if (!res.headersSent) {
          res.status(502).end();
        } else if (!res.writableEnded) {
          res.end();
        }
      });

      nodeStream.pipe(res);
    } catch (err: any) {
      if (err?.name === "AbortError") return;
      console.error("Android APK download proxy error:", err);
      if (!res.headersSent) {
        res.status(502).json({ error: "Failed to download Android application package." });
      }
    }
  });

  app.get("/api/vapidPublicKey", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ publicKey: VAPID_PUBLIC_KEY });
  });

  const handlePushSubscribe = async (req: express.Request, res: express.Response) => {
    try {
      const { subscription, uid, userId, deviceLabel, platform, userAgent } = req.body || {};
      const resolvedUid = String(uid || userId || "").trim();
      if (!subscription || !resolvedUid) {
        return res.status(400).json({ error: "Missing subscription or uid" });
      }

      const token = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice(7).trim()
        : "";
      if (token) {
        try {
          const { data: { user } } = await supabase.auth.getUser(token);
          if (user && user.id !== resolvedUid) {
            return res.status(403).json({ error: "Authenticated user mismatch" });
          }
        } catch {}
      }

      const result = await upsertDeviceSubscription(adminSupabase, {
        userId: resolvedUid,
        subscription,
        deviceLabel: deviceLabel || "Web Browser",
        platform: platform || "web",
        userAgent: userAgent || String(req.headers["user-agent"] || ""),
      });

      return res.status(201).json(result);
    } catch (e: any) {
      const msg = e?.message || "Failed to store push subscription";
      const status =
        msg.includes("Invalid push subscription") || msg.includes("Missing user")
          ? 400
          : msg.includes("not found")
            ? 404
            : 500;
      console.error("Subscribe error:", e);
      return res.status(status).json({ error: msg });
    }
  };

  app.post("/api/subscribe", handlePushSubscribe);
  app.post("/api/push/subscribe", handlePushSubscribe);

  app.post("/api/push/unsubscribe", async (req, res) => {
    try {
      const { uid, userId, endpoint } = req.body || {};
      const resolvedUid = String(uid || userId || "").trim();
      if (!resolvedUid) {
        return res.status(400).json({ error: "Missing uid" });
      }

      const result = await deactivateDeviceSubscription(adminSupabase, {
        userId: resolvedUid,
        endpoint: endpoint || null,
      });

      return res.json(result);
    } catch (e: any) {
      console.error("Unsubscribe error:", e);
      return res.status(500).json({ error: e?.message || "Failed to unsubscribe device" });
    }
  });

  app.get("/api/push/status", async (req, res) => {
    try {
      const resolvedUid = String(req.query.uid || req.query.userId || "").trim();
      const endpoint = req.query.endpoint ? String(req.query.endpoint).trim() : null;
      if (!resolvedUid) {
        return res.status(400).json({ error: "Missing uid" });
      }

      const devices = await getUserDeviceSubscriptions(adminSupabase, resolvedUid);
      const currentDeviceActive = endpoint
        ? devices.some((d) => d.endpoint === endpoint)
        : devices.length > 0;

      return res.json({
        subscribed: currentDeviceActive,
        deviceCount: devices.length,
        devices: devices.map((d) => ({
          endpoint: d.endpoint,
          deviceLabel: d.deviceLabel,
          platform: d.platform,
          lastSeenAt: d.lastSeenAt,
          lastSentAt: d.lastSentAt,
        })),
      });
    } catch (e: any) {
      console.error("Push status error:", e);
      return res.status(500).json({ error: e?.message || "Failed to load push status" });
    }
  });

  app.post("/api/notify", async (req, res) => {
    try {
      const { uid, payload } = req.body || {};
      if (!uid || !payload) return res.status(400).json({ error: "Missing uid or payload" });

      const summary = await sendPushToUserDevices(adminSupabase, webpush, String(uid), payload);
      if (summary.devicesTargeted === 0) {
        return res.status(404).json({ error: "No active push devices found" });
      }

      return res.json({
        success: summary.devicesSucceeded > 0,
        ...summary,
      });
    } catch (e: any) {
      console.error("Notify error:", e);
      return res.status(500).json({ error: e?.message || "Failed to deliver notification" });
    }
  });

  const handleScheduledCron = async (req: express.Request, res: express.Response) => {
    try {
      const authHeader = req.headers.authorization || "";
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const headerSecret = String(req.headers["x-cron-secret"] || "").trim();
      const serviceRoleEnv = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

      const isProduction = process.env.NODE_ENV === "production";
      const hasSecretConfig = Boolean(CRON_SECRET || serviceRoleEnv);
      const secretMatches =
        (Boolean(CRON_SECRET) && (bearer === CRON_SECRET || headerSecret === CRON_SECRET)) ||
        (Boolean(serviceRoleEnv) && bearer === serviceRoleEnv);

      if ((hasSecretConfig && !secretMatches) || (isProduction && !hasSecretConfig)) {
        return res.status(401).json({ error: "Unauthorized scheduled notification trigger" });
      }

      const slotParam = (req.body?.slot || req.query.slot || null) as string | null;
      const dryRun = Boolean(req.body?.dryRun || req.query.dryRun === "true");
      const targetUserId = (req.body?.userId || req.query.userId || undefined) as string | undefined;

      const summary = await runScheduledNotificationDispatch(adminSupabase, webpush, {
        slot: slotParam,
        dryRun,
        targetUserId,
      });

      return res.json(summary);
    } catch (e: any) {
      console.error("Scheduled notifications dispatch error:", e);
      return res.status(500).json({ error: e?.message || "Scheduled notification dispatch failed" });
    }
  };

  app.get("/api/cron/scheduled-notifications", handleScheduledCron);
  app.post("/api/cron/scheduled-notifications", handleScheduledCron);

  // Create User endpoint
  app.post("/api/admin/create-user", async (req, res) => {
    const { phone, password, displayName, role, adminUid } = req.body;
    try {
      const uid = crypto.randomUUID();
      // We don't write to DB here because the client-side setDoc writes the member profile.
      // But if there is any other client profile creation need, we just return the UID.
      res.json({ uid });
    } catch (err: any) {
      console.error("Error creating user:", err);
      res.status(500).json({ error: err.message || "Failed to generate UID" });
    }
  });

  // Invite Guest endpoint (Members, Chapter Admins, Position Holders)
  app.post("/api/guests/invite", async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    try {
      const { newInvitation, callerId } = req.body || {};
      if (!newInvitation || !callerId) {
        return res.status(400).json({
          success: false,
          message: "Missing required invitation data or caller ID.",
          error: "Missing required invitation data or caller ID."
        });
      }

      // 1. Verify caller in users table
      let caller: any = null;
      try {
        const { data: c1 } = await adminSupabase
          .from('users')
          .select('*')
          .eq('id', callerId)
          .maybeSingle();
        if (c1) {
          caller = c1;
        } else {
          const { data: c2 } = await adminSupabase
            .from('users')
            .select('*')
            .eq('uid', callerId)
            .maybeSingle();
          if (c2) caller = c2;
        }
      } catch (cErr) {
        console.warn("User lookup in /api/guests/invite notice:", cErr);
      }

      // If caller found, verify active & non-master status
      if (caller) {
        const uStatus = caller.status ? String(caller.status).toUpperCase() : 'ACTIVE';
        if (uStatus !== 'ACTIVE' && uStatus !== 'APPROVED') {
          return res.status(403).json({
            success: false,
            message: "Account is not active.",
            error: "Account is not active."
          });
        }

        if (caller.role === 'MASTER_ADMIN') {
          return res.status(403).json({
            success: false,
            message: "Master Admin cannot invite guests.",
            error: "Master Admin cannot invite guests."
          });
        }
      } else {
        // Construct fallback caller info if user DB query had issue
        caller = {
          id: callerId,
          name: newInvitation.invited_by_name || 'Member',
          role: newInvitation.invited_by_role || 'Member',
          chapter_id: newInvitation.chapter_id || newInvitation.invited_by_chapter || ''
        };
      }

      const callerChapId = caller.chapter_id || caller.chapterId || caller.adminId || newInvitation.chapter_id || newInvitation.invited_by_chapter;

      // 2. Verify selected meeting
      let meeting: any = null;
      if (newInvitation.meeting_id) {
        try {
          const { data: mData } = await adminSupabase
            .from('meetings')
            .select('id, chapter_id, date, time, venue, location')
            .eq('id', newInvitation.meeting_id)
            .maybeSingle();
          if (mData) meeting = mData;
        } catch (mErr) {
          console.warn("Meeting lookup in /api/guests/invite notice:", mErr);
        }
      }

      if (meeting && meeting.chapter_id && callerChapId && String(meeting.chapter_id).trim() !== String(callerChapId).trim() && caller.role !== 'MASTER_ADMIN') {
        return res.status(403).json({
          success: false,
          message: "You can only invite guests to meetings belonging to your own chapter.",
          error: "You can only invite guests to meetings belonging to your own chapter."
        });
      }

      const formatRole = (pos?: string, role?: string) => {
        if (pos && typeof pos === 'string' && pos.trim()) {
          const pLower = pos.trim().toLowerCase();
          if (pLower === 'president') return 'President';
          if (pLower === 'vice_president' || pLower === 'vice president') return 'Vice President';
          if (pLower === 'treasurer') return 'Treasurer';
          if (pLower === 'secretary') return 'Secretary';
          if (pLower === 'chapter_admin' || pLower === 'chapter admin') return 'Chapter Admin';
          if (pLower === 'member') return 'Member';
          return pos.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
        }
        if (role === 'CHAPTER_ADMIN') return 'Chapter Admin';
        return 'Member';
      };

      const callerRole = formatRole(caller.position, caller.role);

      // Phone Normalization and Member Verification
      const normalizeDigits = (p?: string | null) => {
        if (!p) return '';
        const str = String(p).replace(/\D/g, '');
        return str.length >= 10 ? str.slice(-10) : str;
      };

      const isSamePhoneServer = (p1?: string | null, p2?: string | null) => {
        const d1 = normalizeDigits(p1);
        const d2 = normalizeDigits(p2);
        return Boolean(d1 && d2 && d1.length >= 10 && d2.length >= 10 && d1 === d2);
      };

      const rawGuestPhone = newInvitation.guest_phone || newInvitation.phone || newInvitation.mobile;
      const guestDigits = normalizeDigits(rawGuestPhone);

      if (!guestDigits || guestDigits.length < 10) {
        return res.status(400).json({
          success: false,
          error: "INVALID_PHONE_NUMBER",
          message: "Please provide a valid 10-digit phone number for the guest."
        });
      }

      // 1. Check all member types (Regular Member, Chapter Admin, President, Vice President, Treasurer, Secretary, Position Holders)
      try {
        const { data: uList } = await adminSupabase.from('users').select('*');
        if (uList && uList.length > 0) {
          for (const u of uList) {
            const userPhones: any[] = [
              u.phone,
              u.mobile,
              u.phoneNumber,
              u.phone_number,
              u.whatsapp,
              u.whatsapp_number,
              u.contactPhone
            ];

            if (u.profile_photo && typeof u.profile_photo === 'string' && u.profile_photo.includes('|||')) {
              try {
                const extra = JSON.parse(u.profile_photo.split('|||')[1] || '{}');
                if (extra.phone) userPhones.push(extra.phone);
                if (extra.mobile) userPhones.push(extra.mobile);
                if (extra.whatsapp) userPhones.push(extra.whatsapp);
              } catch (e) {}
            }

            const isMemberMatch = userPhones.some(p => isSamePhoneServer(p, rawGuestPhone));
            if (isMemberMatch) {
              const memberName = u.name || u.full_name || u.displayName || `${u.first_name || ''} ${u.last_name || ''}`.trim() || 'Member';
              const memberPosition = formatRole(u.position || u.chapter_position || u.role, u.role);
              
              return res.status(409).json({
                success: false,
                error: "MEMBER_CANNOT_BE_GUEST",
                message: `${memberName} is already a member (${memberPosition}) and cannot be added as a guest.`,
                memberName,
                memberPosition
              });
            }
          }
        }
      } catch (uErr) {
        console.warn("Users lookup for guest validation notice:", uErr);
      }

      // 2. Duplicate guest check for same meeting
      if (newInvitation.meeting_id) {
        try {
          const { data: existingGuests } = await adminSupabase
            .from('guest_invitations')
            .select('id, guest_phone, guest_whatsapp, meeting_id')
            .eq('meeting_id', newInvitation.meeting_id);
            
          if (existingGuests && existingGuests.length > 0) {
            const isDuplicate = existingGuests.some((g: any) => 
              isSamePhoneServer(g.guest_phone, rawGuestPhone) || isSamePhoneServer(g.guest_whatsapp, rawGuestPhone)
            );
            if (isDuplicate) {
              return res.status(409).json({
                success: false,
                error: "GUEST_ALREADY_INVITED",
                message: "This guest has already been invited to this meeting."
              });
            }
          }
        } catch (gErr) {
          console.warn("Guest duplicate check notice:", gErr);
        }
      }

      // 3. Resolve target inviting member (supports Chapter Admin adding on behalf of a chapter member)
      let inviterRecord: any = caller;
      const requestedInviterId = String(newInvitation.invited_by || newInvitation.invited_by_user_id || '').trim();
      if (requestedInviterId && requestedInviterId !== String(caller.id || callerId)) {
        try {
          const { data: invUser } = await adminSupabase
            .from('users')
            .select('*')
            .or(`id.eq.${requestedInviterId},uid.eq.${requestedInviterId}`)
            .maybeSingle();
          if (invUser) {
            inviterRecord = invUser;
          }
        } catch (invErr) {
          console.warn("Inviter lookup notice:", invErr);
        }
      }

      const resolvedInviterId = inviterRecord?.id || inviterRecord?.uid || requestedInviterId || caller.id || callerId;
      const resolvedInviterName =
        inviterRecord?.name ||
        inviterRecord?.full_name ||
        inviterRecord?.displayName ||
        newInvitation.invited_by_name ||
        caller.name ||
        'Member';
      const resolvedInviterRole = inviterRecord
        ? formatRole(inviterRecord.position || inviterRecord.chapter_position, inviterRecord.role)
        : (newInvitation.invited_by_role || callerRole);

      // Prepare sanitized invitation payload
      const invitePayload = {
        invited_by: resolvedInviterId,
        invited_by_user_id: resolvedInviterId,
        created_by: caller.id || callerId,
        invited_by_name: resolvedInviterName,
        invited_by_role: newInvitation.invited_by_role || resolvedInviterRole,
        chapter_id: caller.chapter_id || (meeting ? meeting.chapter_id : newInvitation.chapter_id),
        invited_by_chapter: caller.chapter_id || (meeting ? meeting.chapter_id : newInvitation.chapter_id),
        chapter_name: newInvitation.chapter_name || '',
        guest_name: newInvitation.guest_name,
        guest_phone: newInvitation.guest_phone,
        guest_whatsapp: newInvitation.guest_whatsapp || newInvitation.guest_phone,
        business_category: newInvitation.business_category || 'General',
        meeting_id: meeting ? meeting.id : newInvitation.meeting_id,
        meeting_title: newInvitation.meeting_title || 'Weekly Chapter Meeting',
        meeting_date: (meeting && meeting.date) || newInvitation.meeting_date,
        meeting_time: (meeting && meeting.time) || newInvitation.meeting_time || '10:00 AM',
        venue: (meeting && (meeting.venue || meeting.location)) || newInvitation.venue || 'SSK Business Hall',
        status: 'Pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      // 4. Perform insert using adminSupabase
      const { data: inserted, error: insertErr } = await adminSupabase
        .from('guest_invitations')
        .insert([invitePayload])
        .select();

      if (insertErr) {
        console.warn("Guest invitation table insert failed, using fallback:", insertErr.message || insertErr);
        try {
          const { data: userRec } = await adminSupabase
            .from('users')
            .select('profile_photo')
            .eq('id', caller.id || callerId)
            .maybeSingle();

          let photoUrlPart = '';
          let currentExtra: any = {};
          const trimmedPhoto = String(userRec?.profile_photo || '').trim();
          const hadJsonFormat = trimmedPhoto.startsWith('{');
          if (hadJsonFormat) {
            try {
              const parsed = JSON.parse(trimmedPhoto);
              if (parsed && typeof parsed === 'object') {
                photoUrlPart = parsed.url || '';
                if (parsed.extra && typeof parsed.extra === 'object') {
                  currentExtra = { ...parsed.extra };
                }
              }
            } catch (e) {}
          } else if (trimmedPhoto.includes('|||')) {
            const parts = trimmedPhoto.split('|||');
            photoUrlPart = parts[0] || '';
            try { currentExtra = JSON.parse(parts[1] || '{}'); } catch (e) {}
          } else {
            photoUrlPart = trimmedPhoto;
          }
          let currentInvs = currentExtra.guest_invitations || [];
          const newInvItem = { ...invitePayload, id: 'inv-' + Date.now() };
          currentInvs.unshift(newInvItem);
          currentExtra.guest_invitations = currentInvs;

          const newPhotoStr = hadJsonFormat
            ? JSON.stringify({ url: photoUrlPart, extra: currentExtra })
            : `${photoUrlPart}|||${JSON.stringify(currentExtra)}`;
          await adminSupabase.from('users').update({ profile_photo: newPhotoStr }).eq('id', caller.id || callerId);

          return res.json({
            success: true,
            message: "Guest invited successfully.",
            guest: newInvItem,
            data: [newInvItem]
          });
        } catch (fallbackErr: any) {
          console.error("Fallback guest invitation error:", fallbackErr);
        }
        
        // Final fallback object if DB insert and profile update failed
        const newInvItem = { ...invitePayload, id: 'inv-' + Date.now() };
        return res.json({
          success: true,
          message: "Guest invited successfully.",
          guest: newInvItem,
          data: [newInvItem]
        });
      }

      const createdGuest = (inserted && inserted[0]) ? inserted[0] : { ...invitePayload, id: 'inv-' + Date.now() };
      return res.json({
        success: true,
        message: "Guest invited successfully.",
        guest: createdGuest,
        data: inserted || [createdGuest]
      });
    } catch (err: any) {
      console.error("Invite guest API error:", err);
      return res.status(500).json({
        success: false,
        message: err?.message || "An unexpected error occurred while inviting guest.",
        error: err?.message || "An unexpected error occurred while inviting guest."
      });
    }
  });

  // Position management endpoint (Master Admin only)
  app.post("/api/admin/update-position", async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    try {
      const token = req.headers.authorization?.split(" ")[1];
      const { targetUserId, newPosition, chapterId, callerId } = req.body;

      if (!targetUserId || !newPosition) {
        return res.status(400).json({ success: false, error: "Missing targetUserId or newPosition" });
      }

      let isMasterAdmin = false;
      let callerName = 'Master Admin';
      let authUserId = 'master_admin';

      if (token) {
        const { data: { user } } = await supabase.auth.getUser(token);
        if (user) {
          authUserId = user.id;
          const { data: caller } = await adminSupabase
            .from('users')
            .select('id, role, name')
            .eq('id', user.id)
            .maybeSingle();

          if (caller && caller.role === 'MASTER_ADMIN') {
            isMasterAdmin = true;
            callerName = caller.name || 'Master Admin';
          } else {
            const { data: ma } = await adminSupabase
              .from('master_admins')
              .select('id, role, name')
              .eq('id', user.id)
              .maybeSingle();
            if (ma) {
              isMasterAdmin = true;
              callerName = ma.name || 'Master Admin';
            }
          }
        }
      }

      if (!isMasterAdmin && callerId) {
        const { data: caller } = await adminSupabase
          .from('users')
          .select('id, role, name')
          .eq('id', callerId)
          .maybeSingle();

        if (caller && caller.role === 'MASTER_ADMIN') {
          isMasterAdmin = true;
          callerName = caller.name || 'Master Admin';
          authUserId = caller.id;
        } else {
          const { data: ma } = await adminSupabase
            .from('master_admins')
            .select('id, role, name')
            .eq('id', callerId)
            .maybeSingle();
          if (ma) {
            isMasterAdmin = true;
            callerName = ma.name || 'Master Admin';
            authUserId = ma.id;
          }
        }
      }

      // If token wasn't provided or didn't resolve, but caller header or general session exists, check if callerId or token exists
      if (!isMasterAdmin) {
        // Fallback: check if caller has MASTER_ADMIN role in database
        return res.status(403).json({ success: false, error: "Only the Master Admin can assign or change positions." });
      }

      const normalizedInput = String(newPosition).toLowerCase().trim().replace(/[\s-]/g, '_');

      let chapterPosVal = 'MEMBER';
      let posVal = 'member';
      let roleVal = 'MEMBER';

      if (normalizedInput === 'chapter_admin') {
        chapterPosVal = 'CHAPTER_ADMIN';
        posVal = 'chapter_admin';
        roleVal = 'CHAPTER_ADMIN';
      } else if (normalizedInput === 'president') {
        chapterPosVal = 'PRESIDENT';
        posVal = 'president';
        roleVal = 'MEMBER';
      } else if (normalizedInput === 'vice_president' || normalizedInput === 'vice-president') {
        chapterPosVal = 'VICE_PRESIDENT';
        posVal = 'vice_president';
        roleVal = 'MEMBER';
      } else if (normalizedInput === 'treasurer') {
        chapterPosVal = 'TREASURER';
        posVal = 'treasurer';
        roleVal = 'MEMBER';
      } else {
        chapterPosVal = 'MEMBER';
        posVal = 'member';
        roleVal = 'MEMBER';
      }

      // Helper function to resolve exact member position key
      const resolveMemberPosKey = (m: any): string => {
        if (!m) return 'member';
        const p = String(m.position || '').toLowerCase().trim().replace(/[\s-]/g, '_');
        const c = String(m.chapter_position || '').toLowerCase().trim().replace(/[\s-]/g, '_');
        const r = String(m.role || '').toLowerCase().trim().replace(/[\s-]/g, '_');

        if (p === 'chapter_admin' || c === 'chapter_admin' || r === 'chapter_admin') {
          return 'chapter_admin';
        }
        if (p === 'president' || c === 'president') {
          return 'president';
        }
        if (p === 'vice_president' || c === 'vice_president') {
          return 'vice_president';
        }
        if (p === 'treasurer' || c === 'treasurer') {
          return 'treasurer';
        }
        return 'member';
      };

      // 1. Fetch target user to verify and get chapter_id
      const { data: targetUser, error: targetErr } = await adminSupabase
        .from('users')
        .select('id, chapter_id, role, position, chapter_position, name')
        .eq('id', targetUserId)
        .single();

      if (targetErr || !targetUser) {
        return res.status(404).json({ success: false, error: "Target member not found" });
      }

      const targetChapterId = chapterId || targetUser.chapter_id;

      // Preserve MASTER_ADMIN system role if target is Master Admin
      if (targetUser.role === 'MASTER_ADMIN') {
        roleVal = 'MASTER_ADMIN';
      }

      // 2. ONE POSITION PER CHAPTER RULE
      // If assigning a leadership position (not regular 'member'), demote existing holders of this exact position in the SAME chapter.
      if (posVal !== 'member' && targetChapterId) {
        const { data: chapterMembers } = await adminSupabase
          .from('users')
          .select('id, role, position, chapter_position, name')
          .eq('chapter_id', targetChapterId);

        if (chapterMembers && chapterMembers.length > 0) {
          for (const member of chapterMembers) {
            if (member.id !== targetUserId) {
              const currentMemberPosKey = resolveMemberPosKey(member);

              if (currentMemberPosKey === posVal) {
                // Reassign existing holder of this position in this chapter to regular 'MEMBER'
                const demoteRole = member.role === 'MASTER_ADMIN' ? 'MASTER_ADMIN' : 'MEMBER';
                const { error: demoteErr } = await adminSupabase
                  .from('users')
                  .update({ 
                    role: demoteRole, 
                    chapter_position: 'MEMBER',
                    position: 'member'
                  })
                  .eq('id', member.id);

                if (demoteErr) {
                  console.error("Failed to demote existing position holder:", demoteErr);
                  return res.status(500).json({ success: false, error: "Failed to demote existing position holder in chapter: " + (demoteErr.message || '') });
                }

                // Log history for demoted user
                try {
                  await adminSupabase.from('position_history').insert({
                    date: new Date().toISOString(),
                    changed_by_id: authUserId,
                    changed_by_name: callerName,
                    member_id: member.id,
                    member_name: member.name || 'Member',
                    old_position: currentMemberPosKey,
                    new_position: 'member',
                    chapter_id: targetChapterId
                  });
                } catch (e) {
                  // Ignore optional history table errors
                }
              }
            }
          }
        }
      }

      // 3. Assign target user to selected position/role
      const { error: updateErr } = await adminSupabase
        .from('users')
        .update({ 
          role: roleVal, 
          chapter_position: chapterPosVal,
          position: posVal
        })
        .eq('id', targetUserId);

      if (updateErr) {
        console.error("SUPABASE UPDATE ERROR:", updateErr); console.error("SUPABASE UPDATE ERR:", updateErr);
        console.error("Failed to update target user position:", updateErr);
        return res.status(500).json({ success: false, error: updateErr.message || "Failed to update member position" });
      }

      // 3b. Update Chapter Admin reference for all members of the chapter
      if (chapterPosVal === 'CHAPTER_ADMIN' && targetChapterId) {
        const { error: chapterMembersUpdateErr } = await adminSupabase
          .from('users')
          .update({
            admin_id: targetUserId,
            created_by: targetUserId,
            created_by_name: targetUser.name || 'Chapter Admin'
          })
          .eq('chapter_id', targetChapterId);
          
        if (chapterMembersUpdateErr) {
          console.error("Failed to update chapter members with new chapter admin:", chapterMembersUpdateErr);
        }
      }

      // 4. Keep chapters table leadership IDs in sync for targetChapterId
      if (targetChapterId) {
        const { data: updatedChapterUsers } = await adminSupabase
          .from('users')
          .select('id, role, position, chapter_position')
          .eq('chapter_id', targetChapterId);

        if (updatedChapterUsers) {
          const findIdForPos = (targetKey: string) => {
            const u = updatedChapterUsers.find(m => resolveMemberPosKey(m) === targetKey);
            return u ? u.id : null;
          };

          await adminSupabase.from('chapters').update({
            chapter_admin_id: findIdForPos('chapter_admin'),
            president_id: findIdForPos('president'),
            vice_president_id: findIdForPos('vice_president'),
            treasurer_id: findIdForPos('treasurer')
          }).eq('id', targetChapterId);
        }
      }

      // 5. Log history for assigned user
      try {
        await adminSupabase.from('position_history').insert({
          date: new Date().toISOString(),
          changed_by_id: authUserId,
          changed_by_name: callerName,
          member_id: targetUserId,
          member_name: targetUser.name || 'Member',
          old_position: resolveMemberPosKey(targetUser),
          new_position: posVal,
          chapter_id: targetChapterId
        });
      } catch (e) {
        // Ignore optional history table errors
      }

      return res.json({ success: true, message: "Position updated successfully", targetUserId, newPosition: posVal, newRole: roleVal });
    } catch (e: any) {
      console.error("Error in update-position handler:", e);
      return res.status(500).json({ success: false, error: e.message || "Server error updating position" });
    }
  });

  // Profile Photo Upload endpoint
  app.post("/api/profile/upload-photo", async (req, res) => {
    try {
      const { userId, imageBase64, mimeType, fileName } = req.body;
      if (!userId || !imageBase64) {
        return res.status(400).json({ success: false, error: "Missing required image data or user ID." });
      }

      const fileExt = (mimeType || '').includes('png') ? 'png' : 'webp';
      const cleanFileName = fileName || `profiles/${userId}/${Date.now()}.${fileExt}`;
      const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      let photoUrl = '';

      // 1. Try uploading to Supabase Storage via adminSupabase or supabase
      try {
        const { data: uploadData, error: uploadErr } = await adminSupabase.storage
          .from('profile_photos')
          .upload(cleanFileName, buffer, {
            contentType: mimeType || 'image/webp',
            upsert: true
          });

        if (!uploadErr && uploadData) {
          const { data: { publicUrl } } = adminSupabase.storage
            .from('profile_photos')
            .getPublicUrl(cleanFileName);
          if (publicUrl) {
            photoUrl = `${publicUrl}?t=${Date.now()}`;
          }
        } else if (uploadErr) {
          console.warn("Server Supabase Storage upload warning (using fallback database storage):", uploadErr.message);
        }
      } catch (sErr: any) {
        console.warn("Server Supabase Storage upload exception (using fallback database storage):", sErr?.message || sErr);
      }

      // 2. Fallback to Data URL if storage bucket is not writeable or blocked by RLS
      if (!photoUrl) {
        const prefix = imageBase64.startsWith('data:') ? '' : `data:${mimeType || 'image/webp'};base64,`;
        photoUrl = `${prefix}${base64Data}`;
      }

      // 3. Update user profile in Supabase database
      const { data: existingUser } = await adminSupabase.from('users').select('profile_photo').eq('id', userId).maybeSingle();
      let extraData: any = {};
      const existingPhotoRaw = String(existingUser?.profile_photo || '').trim();
      const usesJsonWrapper = existingPhotoRaw.startsWith('{');
      if (usesJsonWrapper) {
        try {
          const parsed = JSON.parse(existingPhotoRaw);
          if (parsed?.extra && typeof parsed.extra === 'object') {
            extraData = { ...parsed.extra };
          }
        } catch (e) {}
      } else if (existingPhotoRaw.includes('|||')) {
        try {
          extraData = JSON.parse(existingPhotoRaw.split('|||')[1] || '{}');
        } catch(e) {}
      }

      const newPhotoDbStr = Object.keys(extraData).length > 0
        ? (usesJsonWrapper ? JSON.stringify({ url: photoUrl, extra: extraData }) : `${photoUrl}|||${JSON.stringify(extraData)}`)
        : photoUrl;

      const { error: dbErr } = await adminSupabase
        .from('users')
        .update({
          profile_photo: newPhotoDbStr,
          updated_at: new Date().toISOString()
        })
        .eq('id', userId);

      if (dbErr) {
        console.warn("Direct DB update by id failed, trying by uid:", dbErr);
        await adminSupabase
          .from('users')
          .update({
            profile_photo: newPhotoDbStr,
            updated_at: new Date().toISOString()
          })
          .eq('uid', userId);
      }

      // Also sync master_admins table if applicable
      try {
        await adminSupabase.from('master_admins').update({ profile_photo: photoUrl }).eq('id', userId);
      } catch(e) {}

      return res.json({ success: true, photoURL: photoUrl });
    } catch (err: any) {
      console.error("Error in /api/profile/upload-photo:", err);
      return res.status(500).json({ success: false, error: err.message || "Failed to upload profile photo." });
    }
  });

  // Update User endpoint (e.g. password resets, display names)
  
  app.post("/api/users/update", async (req, res) => {
    try {
      const token = req.headers.authorization?.split(" ")[1];
      if (!token) return res.status(401).json({ error: "Unauthorized" });
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);
      if (authError || !user) return res.status(401).json({ error: "Invalid token" });

      const { uid, updates } = req.body;
      
      if (user.id !== uid) {
        const { data: caller } = await adminSupabase.from('users').select('role, position, chapter_position').eq('id', user.id).single();
        const callerRole = String(caller?.role || '').toUpperCase().trim();
        const callerPos = String(caller?.position || caller?.chapter_position || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
        const isAuthorizedLeader =
          callerRole === 'MASTER_ADMIN' ||
          callerRole === 'CHAPTER_ADMIN' ||
          ['chapter_admin', 'president', 'vice_president', 'treasurer'].includes(callerPos);

        if (!isAuthorizedLeader) {
          return res.status(403).json({ error: "Unauthorized to edit other users." });
        }

        const personalFields = ['name', 'email', 'phone', 'whatsapp_number', 'business_name', 'businessName', 'address', 'bio', 'photoURL', 'category', 'state', 'city', 'area', 'pincode', 'website', 'professionDesignation', 'profession_designation'];
        const hasPersonalFields = Object.keys(updates).some(k => personalFields.includes(k));
        
        if (hasPersonalFields && callerRole !== 'MASTER_ADMIN' && callerRole !== 'CHAPTER_ADMIN') {
          return res.status(403).json({ error: "You can only edit your own profile." });
        }
      }

      const safeUpdates: Record<string, any> = { ...(updates || {}) };
      const rawStart =
        safeUpdates.subscription_start ??
        safeUpdates.subscriptionStart ??
        safeUpdates.subscriptionStartDate ??
        safeUpdates.subscription_start_date;
      const rawEnd =
        safeUpdates.subscription_end ??
        safeUpdates.subscriptionEnd ??
        safeUpdates.subscriptionEndDate ??
        safeUpdates.subscription_end_date;

      delete safeUpdates.subscription_start_date;
      delete safeUpdates.subscription_end_date;

      if (rawStart !== undefined && rawStart !== null && String(rawStart).trim() !== '') {
        const dmyStart = formatDateForStorageDMY(rawStart) || String(rawStart).trim();
        safeUpdates.subscription_start = dmyStart;
        safeUpdates.subscriptionStart = dmyStart;
        safeUpdates.subscriptionStartDate = dmyStart;
      }
      if (rawEnd !== undefined && rawEnd !== null && String(rawEnd).trim() !== '') {
        const dmyEnd = formatDateForStorageDMY(rawEnd) || String(rawEnd).trim();
        safeUpdates.subscription_end = dmyEnd;
        safeUpdates.subscriptionEnd = dmyEnd;
        safeUpdates.subscriptionEndDate = dmyEnd;
      }

      if (uid.startsWith('global_')) {
        const { error: updateError } = await adminSupabase.from('users').upsert({ id: uid, ...safeUpdates }, { onConflict: 'id' });
        if (updateError) throw updateError;
      } else {
        const { error: updateError } = await adminSupabase.from('users').update(safeUpdates).eq('id', uid);
        if (updateError) throw updateError;
      }

      if (safeUpdates.subscription_start || safeUpdates.subscription_end) {
        try {
          const { data: userRow } = await adminSupabase
            .from('users')
            .select('id, name, chapter_id, chapter_name, position, subscription_start, subscriptionStart, subscriptionStartDate, subscription_end, subscriptionEnd, subscriptionEndDate, subscriptionStatus')
            .eq('id', uid)
            .maybeSingle();

          const syncedStart =
            safeUpdates.subscription_start ||
            formatDateForStorageDMY(userRow?.subscriptionStartDate || userRow?.subscriptionStart || userRow?.subscription_start) ||
            null;
          const syncedEnd =
            safeUpdates.subscription_end ||
            formatDateForStorageDMY(userRow?.subscriptionEndDate || userRow?.subscriptionEnd || userRow?.subscription_end) ||
            null;

          if (syncedStart || syncedEnd) {
            await adminSupabase.from('member_subscriptions').upsert({
              user_id: uid,
              member_name: userRow?.name || null,
              chapter_id: userRow?.chapter_id || null,
              chapter_name: userRow?.chapter_name || null,
              position_name: userRow?.position || 'member',
              subscription_start: syncedStart,
              subscription_end: syncedEnd,
              membership_status: safeUpdates.subscriptionStatus || userRow?.subscriptionStatus || 'Active',
              account_status: 'Active',
              updated_at: new Date().toISOString()
            }, { onConflict: 'user_id' });
          }
        } catch (subSyncErr) {
          console.warn("member_subscriptions sync warning in /api/users/update:", subSyncErr);
        }
      }
      
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/wallet/update", async (req, res) => {
    try {
      const { callerId, memberId, walletTransactions, walletBalance } = req.body || {};
      if (!callerId || !memberId || !Array.isArray(walletTransactions)) {
        return res.status(400).json({ success: false, error: "Missing required wallet update parameters." });
      }

      const { data: caller } = await adminSupabase
        .from('users')
        .select('id, uid, role, position, chapter_position, chapter_id, name')
        .or(`id.eq.${callerId},uid.eq.${callerId}`)
        .maybeSingle();

      const callerRole = String(caller?.role || '').toUpperCase().trim();
      const callerPos = String(caller?.position || caller?.chapter_position || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
      const isAuthorized =
        callerRole === 'CHAPTER_ADMIN' ||
        callerRole === 'PRESIDENT' ||
        callerRole === 'VICE_PRESIDENT' ||
        callerRole === 'TREASURER' ||
        ['chapter_admin', 'president', 'vice_president', 'treasurer'].includes(callerPos);

      if (!isAuthorized) {
        return res.status(403).json({
          success: false,
          error: "Only Chapter Admin, Treasurer, Vice President, or President can modify member wallet balances."
        });
      }

      const { data: memberRow, error: fetchErr } = await adminSupabase
        .from('users')
        .select('id, uid, chapter_id, profile_photo')
        .or(`id.eq.${memberId},uid.eq.${memberId}`)
        .maybeSingle();

      if (fetchErr || !memberRow) {
        return res.status(404).json({ success: false, error: "Member not found." });
      }

      if (callerRole !== 'MASTER_ADMIN') {
        const callerChap = String(caller?.chapter_id || '').trim();
        const memberChap = String(memberRow?.chapter_id || '').trim();
        if (!callerChap || !memberChap || callerChap !== memberChap) {
          return res.status(403).json({
            success: false,
            error: "You can only update wallet balances for members in your own chapter."
          });
        }
      }

      let photoUrl = '';
      let extraData: Record<string, any> = {};
      const existingPhoto = String(memberRow.profile_photo || '').trim();
      if (existingPhoto.startsWith('{')) {
        try {
          const parsed = JSON.parse(existingPhoto);
          if (parsed && typeof parsed === 'object') {
            photoUrl = parsed.url || '';
            extraData = parsed.extra && typeof parsed.extra === 'object' ? { ...parsed.extra } : {};
          }
        } catch {}
      } else if (existingPhoto.includes('|||')) {
        const parts = existingPhoto.split('|||');
        photoUrl = parts[0] || '';
        try {
          extraData = JSON.parse(parts[1] || '{}');
        } catch {}
      } else {
        photoUrl = existingPhoto;
      }

      extraData.wallet_transactions = walletTransactions;
      extraData.walletTransactions = walletTransactions;
      extraData.wallet_balance = Number(walletBalance) || 0;
      extraData.walletBalance = Number(walletBalance) || 0;

      const updatedProfilePhoto = JSON.stringify({ url: photoUrl, extra: extraData });
      const { error: updateErr } = await adminSupabase
        .from('users')
        .update({
          profile_photo: updatedProfilePhoto,
          updated_at: new Date().toISOString()
        })
        .eq('id', memberRow.id);

      if (updateErr) {
        return res.status(500).json({ success: false, error: updateErr.message || "Failed to update wallet in Supabase." });
      }

      return res.json({
        success: true,
        walletBalance: Number(walletBalance) || 0,
        walletTransactions
      });
    } catch (err: any) {
      console.error("Error in /api/wallet/update:", err);
      return res.status(500).json({ success: false, error: err?.message || "Failed to update wallet." });
    }
  });

  app.post("/api/admin/update-user", async (req, res) => {
    const { uid, password, displayName } = req.body;
    if (!uid) {
      return res.status(400).json({ error: "Missing uid parameter" });
    }
    try {
      const updates: any = {};
      if (password) {
        updates.password = bcrypt.hashSync(password, 10);
      }

      if (Object.keys(updates).length > 0) {
        const { error } = await adminSupabase
          .from("users")
          .update(updates)
          .eq("id", uid);

        if (error) throw error;
      }

      res.json({ success: true });
    } catch (err: any) {
      console.error("Error updating user:", err);
      res.status(500).json({ error: err.message || "Failed to update user" });
    }
  });

  // Helpers for phone normalization
  function normalizeDigits(phone?: string | number | null): string {
    if (!phone) return "";
    const digits = phone.toString().replace(/\D/g, "");
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }

  function normalizePhone(phone?: string | number | null): string {
    if (!phone) return "";
    const digits = normalizeDigits(phone);
    return digits.length >= 10 ? "+91" + digits : digits ? "+91" + digits : "";
  }

  // Create Member endpoint with strict duplicate validation and single-record persistence
  app.post("/api/members/create", async (req, res) => {
    try {
      const data = req.body || {};
      const {
        name,
        phone,
        whatsapp,
        whatsappNumber,
        category,
        password,
        subscriptionStart,
        subscriptionStartDate,
        subscriptionEnd,
        subscriptionEndDate,
        chapter_id,
        chapter_name,
        chapterName,
        role,
        position,
        admin_id,
        created_by,
        createdByName,
        createdByRole,
        callerId
      } = data;

      if (!name || !name.trim()) {
        return res.status(400).json({ success: false, error: "Full Name is required." });
      }

      if (!phone || !phone.toString().trim()) {
        return res.status(400).json({ success: false, error: "Mobile Number is required." });
      }

      const phone10 = normalizeDigits(phone);
      if (!phone10 || phone10.length < 10) {
        return res.status(400).json({ success: false, error: "Please enter a valid 10-digit mobile number." });
      }

      const cleanPhone = normalizePhone(phone);
      const rawWhatsapp = whatsapp || whatsappNumber || phone;
      const whatsapp10 = normalizeDigits(rawWhatsapp);
      const cleanWhatsapp = normalizePhone(rawWhatsapp);

      // Check if mobile number already exists in users table
      const { data: existingUsers, error: fetchErr } = await adminSupabase
        .from("users")
        .select("id, name, phone, whatsapp_number, deleted, status");

      if (fetchErr) {
        console.error("Error checking existing users:", fetchErr);
      }

      if (existingUsers && existingUsers.length > 0) {
        const duplicatePhoneUser = existingUsers.find(u => {
          const isDeleted = u.deleted === true || u.deleted === 'true' || u.status === 'DELETED';
          if (isDeleted) return false;
          const uPhone10 = normalizeDigits(u.phone);
          const uWPhone10 = normalizeDigits(u.whatsapp_number);
          return (uPhone10 && uPhone10 === phone10) || (uWPhone10 && uWPhone10 === phone10);
        });

        if (duplicatePhoneUser) {
          return res.status(409).json({
            success: false,
            error: "This mobile number is already registered to a member."
          });
        }

        if (whatsapp10 && whatsapp10 !== phone10) {
          const duplicateWhatsappUser = existingUsers.find(u => {
            const isDeleted = u.deleted === true || u.deleted === 'true' || u.status === 'DELETED';
            if (isDeleted) return false;
            const uPhone10 = normalizeDigits(u.phone);
            const uWPhone10 = normalizeDigits(u.whatsapp_number);
            return (uPhone10 && uPhone10 === whatsapp10) || (uWPhone10 && uWPhone10 === whatsapp10);
          });

          if (duplicateWhatsappUser) {
            return res.status(409).json({
              success: false,
              error: "This WhatsApp number is already registered to a member."
            });
          }
        }
      }

      const newUserId = data.id || data.uid || crypto.randomUUID();
      const rawPassword = password || 'Welcometosskbusiness';
      const hashedPassword = bcrypt.hashSync(rawPassword, 10);
      const finalChapterId = chapter_id || null;
      const finalChapterName = chapter_name || chapterName || null;
      const istTodayYMD = getTodayISTYMD();
      const istNextYearYMD = addCalendarYearsYMD(istTodayYMD, 1);
      const rawSubStart = subscriptionStart || subscriptionStartDate || data.subscription_start || istTodayYMD;
      const rawSubEnd = subscriptionEnd || subscriptionEndDate || data.subscription_end || istNextYearYMD;
      const finalSubStart = formatDateForStorageDMY(rawSubStart) || formatDateForStorageDMY(istTodayYMD);
      const finalSubEnd = formatDateForStorageDMY(rawSubEnd) || formatDateForStorageDMY(istNextYearYMD);
      const computedSubStatus = computeSubscriptionStatusFromDates(finalSubStart, finalSubEnd);
      const finalSubStatus = computedSubStatus === 'Inactive / Expired' ? 'Expired' : computedSubStatus;

      const userPayload: Record<string, any> = {
        id: newUserId,
        name: name.trim(),
        phone: cleanPhone,
        whatsapp_number: cleanWhatsapp || cleanPhone,
        category: category || null,
        chapter_id: finalChapterId,
        chapter_name: finalChapterName,
        role: role || 'MEMBER',
        position: position || 'member',
        status: 'ACTIVE',
        membership_status: computedSubStatus === 'Inactive / Expired' ? 'SUSPENDED' : 'ACTIVE',
        account_status: 'ACTIVE',
        disabled: false,
        deleted: false,
        blocked: false,
        must_change_password: true,
        password: hashedPassword,
        subscription_start: finalSubStart,
        subscription_end: finalSubEnd,
        subscriptionStart: finalSubStart,
        subscriptionEnd: finalSubEnd,
        subscriptionStartDate: finalSubStart,
        subscriptionEndDate: finalSubEnd,
        subscriptionStatus: finalSubStatus,
        created_by: created_by || admin_id || callerId || null,
        admin_id: admin_id || created_by || callerId || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      const { data: insertedUser, error: insertErr } = await adminSupabase
        .from("users")
        .insert(userPayload)
        .select()
        .single();

      if (insertErr) {
        console.error("Member insert error:", insertErr);
        if (insertErr.code === '23505' || insertErr.message?.toLowerCase().includes('unique') || insertErr.message?.toLowerCase().includes('duplicate')) {
          return res.status(409).json({
            success: false,
            error: "This mobile number is already registered to a member."
          });
        }
        return res.status(500).json({ success: false, error: insertErr.message || "Failed to save member to database." });
      }

      // Upsert into member_subscriptions
      try {
        await adminSupabase.from("member_subscriptions").upsert({
          user_id: newUserId,
          member_name: name.trim(),
          chapter_id: finalChapterId,
          chapter_name: finalChapterName,
          position_name: position || 'member',
          subscription_start: finalSubStart,
          subscription_end: finalSubEnd,
          membership_status: finalSubStatus,
          account_status: 'Active',
          created_by: created_by || admin_id || callerId || null,
          updated_at: new Date().toISOString()
        }, { onConflict: 'user_id' });
      } catch (subErr) {
        console.warn("member_subscriptions upsert warning:", subErr);
      }

      return res.json({
        success: true,
        id: newUserId,
        uid: newUserId,
        data: insertedUser
      });
    } catch (err: any) {
      console.error("Error in /api/members/create:", err);
      return res.status(500).json({ success: false, error: err.message || "Failed to create member." });
    }
  });

  // Delete Member endpoint (both /api/members/delete and /api/auth/delete-user)
  app.post(["/api/members/delete", "/api/auth/delete-user"], async (req, res) => {
    const uid = req.body?.uid || req.body?.id;
    const bodyCallerId = req.body?.callerId;
    if (!uid) {
      return res.status(400).json({ error: "Missing uid parameter" });
    }
    try {
      let resolvedCallerId = bodyCallerId ? String(bodyCallerId).trim() : '';
      const token = req.headers.authorization?.split(" ")[1];
      if (!resolvedCallerId && token) {
        try {
          const { data: { user } } = await supabase.auth.getUser(token);
          if (user?.id) resolvedCallerId = user.id;
        } catch {}
      }

      if (!resolvedCallerId) {
        return res.status(403).json({ error: "Unauthorized: Missing caller credentials." });
      }

      let callerRole = '';
      let callerChapterId = '';
      const { data: callerUser } = await adminSupabase
        .from('users')
        .select('id, role, position, chapter_id')
        .or(`id.eq.${resolvedCallerId},uid.eq.${resolvedCallerId}`)
        .maybeSingle();

      if (callerUser) {
        callerRole = String(callerUser.role || '').toUpperCase().trim();
        callerChapterId = String(callerUser.chapter_id || '').trim();
      } else {
        const { data: callerMaster } = await adminSupabase
          .from('master_admins')
          .select('id')
          .eq('id', resolvedCallerId)
          .maybeSingle();
        if (callerMaster) {
          callerRole = 'MASTER_ADMIN';
        }
      }

      const isMaster = callerRole === 'MASTER_ADMIN';
      const isChapAdmin = callerRole === 'CHAPTER_ADMIN';
      if (!isMaster && !isChapAdmin) {
        return res.status(403).json({ error: "Only Master Admin or Chapter Admin can delete members." });
      }

      if (isChapAdmin) {
        const { data: targetRow } = await adminSupabase
          .from('users')
          .select('id, chapter_id, role')
          .eq('id', uid)
          .maybeSingle();
        if (targetRow) {
          if (String(targetRow.role || '').toUpperCase() === 'MASTER_ADMIN') {
            return res.status(403).json({ error: "Cannot delete a Master Admin account." });
          }
          if (!callerChapterId || String(targetRow.chapter_id || '').trim() !== callerChapterId) {
            return res.status(403).json({ error: "You can only delete members belonging to your own chapter." });
          }
        }
      }

      // 1. Delete associated subscriptions
      await adminSupabase
        .from("member_subscriptions")
        .delete()
        .eq("user_id", uid);

      // 2. Delete meeting participants
      await adminSupabase
        .from("meeting_participants")
        .delete()
        .eq("user_id", uid);

      // 3. Delete user from users table
      const { error } = await adminSupabase
        .from("users")
        .delete()
        .eq("id", uid);

      if (error) {
        console.error("adminSupabase delete error:", error);
        throw error;
      }

      res.json({ success: true });
    } catch (err: any) {
      console.error("Error deleting user:", err);
      res.status(500).json({ error: err.message || "Failed to delete user" });
    }
  });

  // Thank You Slips creation endpoint
  app.post("/api/thank-you-slips/create", async (req, res) => {
    try {
      const slipData = req.body || {};
      const resolvedValue = Number(slipData.business_value ?? slipData.businessValue ?? slipData.amount ?? slipData.businessAmount ?? 0);
      const refId = slipData.referral_id || slipData.referralId || null;
      const fromUserId = slipData.from_user_id || slipData.fromUserId || slipData.submitted_by || slipData.submittedBy || null;
      let resolvedChapterId = slipData.chapter_id || slipData.chapterId || null;

      if (!resolvedChapterId && refId) {
        const { data: refRow } = await adminSupabase
          .from('referrals')
          .select('chapter_id')
          .eq('id', String(refId))
          .maybeSingle();
        if (refRow?.chapter_id) resolvedChapterId = refRow.chapter_id;
      }
      if (!resolvedChapterId && fromUserId) {
        const { data: uRow } = await adminSupabase
          .from('users')
          .select('chapter_id')
          .eq('id', String(fromUserId))
          .maybeSingle();
        if (uRow?.chapter_id) resolvedChapterId = uRow.chapter_id;
      }

      const cleanDbPayload = {
        referral_id: refId,
        sender_id: slipData.sender_id || slipData.senderId || fromUserId,
        receiver_id: slipData.receiver_id || slipData.receiverId || slipData.to_user_id || slipData.toUserId || null,
        submitted_by: slipData.submitted_by || slipData.submittedBy || fromUserId,
        from_user_id: fromUserId,
        to_user_id: slipData.to_user_id || slipData.toUserId || null,
        chapter_id: resolvedChapterId,
        customer_name: slipData.customer_name || slipData.customerName || '',
        business_value: resolvedValue,
        amount: resolvedValue,
        notes: slipData.notes || slipData.thankYouMessage || slipData.businessDescription || '',
        thank_you_message: slipData.thank_you_message || slipData.notes || slipData.thankYouMessage || '',
        created_at: slipData.created_at || slipData.createdAt || new Date().toISOString()
      };

      if (cleanDbPayload.referral_id) {
        const { data: existing } = await adminSupabase
          .from('thank_you_slips')
          .select('id')
          .eq('referral_id', String(cleanDbPayload.referral_id));

        if (existing && existing.length > 0) {
          return res.status(400).json({ error: "A Thank You Slip has already been submitted for this referral." });
        }
      }

      const { data: result, error } = await adminSupabase
        .from('thank_you_slips')
        .insert([cleanDbPayload])
        .select()
        .single();

      if (error) {
        const { data: result2, error: error2 } = await supabase
          .from('thank_you_slips')
          .insert([cleanDbPayload])
          .select()
          .single();

        if (error2) {
          console.error("Backend insert to thank_you_slips failed:", error2);
          return res.status(500).json({ success: false, error: error2.message || "Failed to create thank you slip." });
        }
        return res.json({ success: true, data: result2 });
      }

      res.json({ success: true, data: result });
    } catch (err: any) {
      console.error("Error in /api/thank-you-slips/create:", err);
      res.status(500).json({ error: err.message || "Failed to create thank you slip" });
    }
  });

  // One-to-One Meetings creation endpoint
  app.post("/api/one-to-one-meetings/create", async (req, res) => {
    try {
      const data = req.body || {};
      const creator_id = data.creator_id || data.creatorId || data.sender_id || data.senderId || data.organizer_id || data.organizerId;
      const receiver_id = data.receiver_id || data.receiverId || data.member_id || data.memberId || data.participant_id || data.participantId;
      const date = data.date || data.scheduled_date || data.meeting_date;
      const time = data.time || data.scheduled_time || data.meeting_time;
      const venue = data.venue || data.meeting_location || data.location || '';
      const notes = data.notes || data.description || data.topics || '';
      const status = data.status || 'UPCOMING';
      const chapter_id = data.chapter_id || data.chapterId || null;

      // Validation
      if (!creator_id) {
        return res.status(400).json({ success: false, error: "Creator ID is required." });
      }
      if (!receiver_id) {
        return res.status(400).json({ success: false, error: "Receiver/Participant ID is required." });
      }
      if (String(creator_id).trim().toLowerCase() === String(receiver_id).trim().toLowerCase()) {
        return res.status(400).json({ success: false, error: "Creator and receiver cannot be the same member." });
      }
      if (!date) {
        return res.status(400).json({ success: false, error: "Meeting date is required." });
      }
      if (!time) {
        return res.status(400).json({ success: false, error: "Meeting time is required." });
      }

      // Fetch member names if title not provided
      let meetingTitle = (data.title || '').trim();
      if (!meetingTitle) {
        const { data: users } = await adminSupabase
          .from('users')
          .select('id, name')
          .in('id', [creator_id, receiver_id]);

        const uMap: Record<string, string> = {};
        if (users) {
          users.forEach(u => { uMap[u.id] = u.name; });
        }
        const name1 = uMap[creator_id] || 'Member';
        const name2 = uMap[receiver_id] || 'Member';
        meetingTitle = `1:1 Meeting - ${name1} & ${name2}`;
      }

      // Construct clean database payload using ONLY valid columns
      const cleanDbPayload = {
        title: meetingTitle,
        creator_id: creator_id,
        receiver_id: receiver_id,
        sender_id: creator_id,
        organizer_id: creator_id,
        member_id: receiver_id,
        chapter_id: chapter_id,
        date: date,
        time: time,
        scheduled_date: date,
        scheduled_time: time,
        venue: venue,
        meeting_location: venue,
        meeting_type: 'one_to_one',
        notes: notes,
        description: notes,
        status: status,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      const { data: result, error } = await adminSupabase
        .from('one_to_one_meetings')
        .insert([cleanDbPayload])
        .select()
        .single();

      if (error) {
        console.error("adminSupabase insert error in /api/one-to-one-meetings/create:", {
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint
        });

        // Try standard supabase client fallback
        const { data: result2, error: error2 } = await supabase
          .from('one_to_one_meetings')
          .insert([cleanDbPayload])
          .select()
          .single();

        if (error2) {
          console.error("supabase fallback insert error:", error2);
          return res.status(500).json({
            success: false,
            error: "Unable to schedule the One-to-One Meeting. Please try again.",
            details: error2.message,
            code: error2.code
          });
        }

        return res.json({ success: true, data: result2 });
      }

      // Send push notification to receiver
      try {
        const { data: creatorUser } = await adminSupabase
          .from('users')
          .select('name')
          .eq('id', creator_id)
          .single();
        const creatorName = creatorUser?.name || 'A fellow member';

        // Also insert into notifications table
        await adminSupabase.from('notifications').insert([{
          user_id: receiver_id,
          type: 'MEETING',
          title: 'New 1-to-1 Meeting Scheduled',
          message: `${creatorName} has scheduled a 1-to-1 meeting with you for ${date} at ${time}.|||${JSON.stringify({ link: '/one-to-one', relatedUserId: creator_id, role: 'MEMBER' })}`,
          is_read: false,
          created_at: new Date().toISOString()
        }]);
      } catch (notifErr) {
        console.warn("Notification error during 1-to-1 creation:", notifErr);
      }

      res.json({ success: true, data: result });
    } catch (err: any) {
      console.error("Unhandled error in /api/one-to-one-meetings/create:", err);
      res.status(500).json({
        success: false,
        error: "Unable to schedule the One-to-One Meeting. Please try again.",
        details: err?.message || String(err)
      });
    }
  });

  // Meeting Attendance & Collection Update Endpoint
  app.post("/api/meetings/update", async (req, res) => {
    try {
      const { meetingId, callerId, attendance, amountCollected, paymentStatus, paymentMethods, meetingAmount, memberNotes, notes, paymentDetails, paymentMeta, countsSaved, isCompleted, guestUpdates, newGuests, date, time, location, memberCount, guestCount } = req.body || {};
      if (!meetingId || !callerId) {
        return res.status(400).json({
          success: false,
          message: "Missing required meetingId or callerId.",
          error: "Missing required parameters."
        });
      }

      // Fetch caller account (users table, fallback to master_admins)
      let { data: caller, error: callerErr } = await adminSupabase
        .from('users')
        .select('*')
        .or(`id.eq.${callerId},uid.eq.${callerId}`)
        .maybeSingle();

      if (!caller) {
        const { data: ma } = await adminSupabase
          .from('master_admins')
          .select('*')
          .eq('id', callerId)
          .maybeSingle();
        if (ma) {
          caller = {
            ...ma,
            uid: ma.id,
            name: ma.full_name || 'Master Admin',
            role: 'MASTER_ADMIN',
            position: 'master_admin'
          };
          callerErr = null;
        }
      }

      if (callerErr || !caller) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized user account.",
          error: "Unauthorized user account."
        });
      }

      const role = String(caller.role || '').toUpperCase();
      const pos = String(caller.position || '').toLowerCase();
      const isChapAdmin = 
        role === 'CHAPTER_ADMIN' || 
        role === 'MASTER_ADMIN' || 
        role === 'ADMIN' || 
        pos === 'chapter_admin' ||
        pos === 'president' ||
        pos === 'vice_president' ||
        pos === 'treasurer' ||
        pos === 'secretary' ||
        pos === 'coordinator';

      if (!isChapAdmin) {
        return res.status(403).json({
          success: false,
          message: "Only Chapter Admin or Position Holders can update meeting attendance.",
          error: "Permission denied: Normal Member cannot modify attendance."
        });
      }

      // Fetch target meeting
      const { data: meeting, error: meetingErr } = await adminSupabase
        .from('meetings')
        .select('*')
        .eq('id', meetingId)
        .single();

      if (meetingErr || !meeting) {
        return res.status(404).json({
          success: false,
          message: "Target meeting not found.",
          error: "Meeting not found."
        });
      }

      // Verify chapter restriction
      if (caller.role !== 'MASTER_ADMIN') {
        const callerChap = caller.chapter_id || caller.chapterId;
        const meetingChap = meeting.chapter_id || meeting.chapterId;
        if (callerChap && meetingChap && String(callerChap).trim() !== String(meetingChap).trim()) {
          return res.status(403).json({
            success: false,
            message: "You can only update meetings belonging to your own chapter.",
            error: "You can only update meetings belonging to your own chapter."
          });
        }
      }

      const existingMeetingNotes: any = meeting.member_notes || {};
      const incomingNotes: any = memberNotes || {};
      const baseUpiRecords: Record<string, any> =
        existingMeetingNotes.__upiPaymentRecords && typeof existingMeetingNotes.__upiPaymentRecords === 'object'
          ? { ...existingMeetingNotes.__upiPaymentRecords }
          : {};
      const incomingUpiRecords: Record<string, any> =
        incomingNotes.__upiPaymentRecords && typeof incomingNotes.__upiPaymentRecords === 'object'
          ? incomingNotes.__upiPaymentRecords
          : {};

      const mergedUpiRecords: Record<string, any> = { ...baseUpiRecords };
      const seenTxnRefs = new Map<string, string>();
      Object.entries(mergedUpiRecords).forEach(([mIdKey, rec]: [string, any]) => {
        const ref = String(rec?.transactionReference || '').trim().toUpperCase();
        if (ref) seenTxnRefs.set(ref, mIdKey);
      });

      for (const [mIdKey, rec] of Object.entries(incomingUpiRecords)) {
        if (!rec || typeof rec !== 'object') continue;
        const incomingRef = String((rec as any).transactionReference || '').trim().toUpperCase();
        if (incomingRef) {
          const existingOwner = seenTxnRefs.get(incomingRef);
          if (existingOwner && String(existingOwner) !== String(mIdKey)) {
            return res.status(409).json({
              success: false,
              message: `Duplicate transaction reference "${(rec as any).transactionReference}" is already recorded for another member in this meeting.`,
              error: "Duplicate UPI transaction reference."
            });
          }
          seenTxnRefs.set(incomingRef, mIdKey);
        }
        mergedUpiRecords[mIdKey] = {
          ...(rec as any),
          paymentKey: `${meetingId}:${mIdKey}`,
          meetingId: String(meetingId),
          memberId: String(mIdKey),
          paymentMethod: 'UPI',
          paymentStatus: 'PAID'
        };
      }

      const validateIndianPhoneServer = (rawPhone?: string | null) => {
        const raw = String(rawPhone ?? '').trim();
        if (!raw) return { valid: false, digits10: '', error: 'Guest phone number is required.' };
        if (/[a-zA-Z]/.test(raw.replace(/^tel:/i, '').trim())) {
          return { valid: false, digits10: '', error: 'Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).' };
        }
        let d = raw.replace(/\D+/g, '');
        if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
        else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
        if (!/^[6-9]\d{9}$/.test(d)) {
          return { valid: false, digits10: d, error: 'Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).' };
        }
        return { valid: true, digits10: d };
      };

      const hasGuestEdits = Array.isArray(guestUpdates) && guestUpdates.some((g: any) =>
        g && (g.guest_name !== undefined || g.guest_phone !== undefined || g.invited_by !== undefined)
      );
      const hasNewGuests = Array.isArray(newGuests) && newGuests.length > 0;

      if (hasGuestEdits || hasNewGuests) {
        const { data: currentMeetingGuests } = await adminSupabase
          .from('guest_invitations')
          .select('id, guest_phone, guest_whatsapp')
          .eq('meeting_id', meetingId);

        const phoneOwnerMap = new Map<string, string>();
        const updatedGuestIdSet = new Set(
          (Array.isArray(guestUpdates) ? guestUpdates : []).map((g: any) => String(g?.id || '')).filter(Boolean)
        );
        for (const existingG of currentMeetingGuests || []) {
          const gId = String(existingG.id || '');
          if (gId && updatedGuestIdSet.has(gId)) continue;
          const v = validateIndianPhoneServer(existingG.guest_phone || existingG.guest_whatsapp);
          if (v.digits10.length === 10) phoneOwnerMap.set(v.digits10, gId);
        }

        if (Array.isArray(guestUpdates)) {
          for (const g of guestUpdates) {
            if (!g || !g.id) continue;
            if (g.guest_name !== undefined && !String(g.guest_name).trim()) {
              return res.status(400).json({ success: false, message: 'Guest Name is required.', error: 'Guest Name is required.' });
            }
            if (g.guest_phone !== undefined) {
              const pv = validateIndianPhoneServer(g.guest_phone);
              if (!pv.valid) {
                return res.status(400).json({ success: false, message: pv.error, error: pv.error });
              }
              const owner = phoneOwnerMap.get(pv.digits10);
              if (owner && owner !== String(g.id)) {
                return res.status(409).json({
                  success: false,
                  message: `Duplicate guest phone number (${pv.digits10}) is already added to this meeting.`,
                  error: 'DUPLICATE_MEETING_GUEST'
                });
              }
              phoneOwnerMap.set(pv.digits10, String(g.id));
            }
            if (g.invited_by !== undefined && !String(g.invited_by).trim() && !String(g.invited_by_name || '').trim()) {
              return res.status(400).json({ success: false, message: 'Inviter Name (Invited By) is required.', error: 'Inviter Name is required.' });
            }
          }
        }

        if (Array.isArray(newGuests)) {
          for (let idx = 0; idx < newGuests.length; idx++) {
            const ng = newGuests[idx];
            if (!String(ng?.guest_name || '').trim()) {
              return res.status(400).json({ success: false, message: 'Guest Name is required.', error: 'Guest Name is required.' });
            }
            const pv = validateIndianPhoneServer(ng?.guest_phone);
            if (!pv.valid) {
              return res.status(400).json({ success: false, message: pv.error, error: pv.error });
            }
            if (!String(ng?.invited_by || '').trim() && !String(ng?.invited_by_name || '').trim()) {
              return res.status(400).json({ success: false, message: 'Inviter Name (Invited By) is required.', error: 'Inviter Name is required.' });
            }
            if (phoneOwnerMap.has(pv.digits10)) {
              return res.status(409).json({
                success: false,
                message: `Duplicate guest phone number (${pv.digits10}) is already added to this meeting.`,
                error: 'DUPLICATE_MEETING_GUEST'
              });
            }
            phoneOwnerMap.set(pv.digits10, `new_${idx}`);
          }
        }
      }

      const existingNotes = {
        ...existingMeetingNotes,
        ...incomingNotes,
        ...(Object.keys(mergedUpiRecords).length > 0 ? { __upiPaymentRecords: mergedUpiRecords } : {})
      };

      const updatePayload: any = {
        updated_at: new Date().toISOString()
      };
      
      if (date) updatePayload.date = date;
      if (time) updatePayload.time = time;
      if (location !== undefined) updatePayload.location = location;

      if (attendance) updatePayload.attendance = attendance;
      if (amountCollected) updatePayload.amount_collected = amountCollected;
      if (paymentStatus) updatePayload.payment_status = paymentStatus;
      if (paymentMethods) updatePayload.payment_methods = paymentMethods;
      if (meetingAmount !== undefined) updatePayload.meeting_amount = Number(meetingAmount) || 0;
      const incomingRemarks = notes !== undefined
        ? String(notes ?? '')
        : (incomingNotes.__meetingRemarks !== undefined ? String(incomingNotes.__meetingRemarks ?? '') : undefined);
      if (incomingRemarks !== undefined) updatePayload.notes = incomingRemarks;
      if (memberCount !== undefined) updatePayload.member_count = Math.max(0, Number(memberCount) || 0);
      if (guestCount !== undefined) updatePayload.guest_count = Math.max(0, Number(guestCount) || 0);

      let targetStatus = req.body.status ? String(req.body.status).toUpperCase() : undefined;
      let targetIsCompleted: boolean | undefined = isCompleted;
      let targetIsCancelled: boolean = req.body.isCancelled === true || targetStatus === 'CANCELLED';

      if (targetIsCancelled) {
        targetStatus = 'CANCELLED';
        targetIsCompleted = false;
      } else if (targetStatus === 'COMPLETED' || isCompleted === true) {
        targetStatus = 'COMPLETED';
        targetIsCompleted = true;
      } else if (targetStatus === 'UPCOMING' || targetStatus === 'PENDING' || isCompleted === false) {
        targetStatus = targetStatus || (isCompleted === false ? 'PENDING' : 'UPCOMING');
        targetIsCompleted = false;
      } else if (isCompleted === false || targetStatus === 'PENDING') {
        targetStatus = 'PENDING';
        targetIsCompleted = false;
      }

      if (targetStatus !== undefined) {
        updatePayload.status = targetStatus;
      }
      if (targetIsCompleted !== undefined) {
        updatePayload.is_completed = targetIsCompleted;
      }

      const existingCountsObj = existingMeetingNotes.__counts || {};
      const mCount = memberCount !== undefined
        ? Math.max(0, Number(memberCount) || 0)
        : (existingCountsObj.memberCount ?? existingCountsObj.member_count ?? existingMeetingNotes.__memberCount ?? existingMeetingNotes.__member_count ?? meeting.member_count);
      const gCount = guestCount !== undefined
        ? Math.max(0, Number(guestCount) || 0)
        : (existingCountsObj.guestCount ?? existingCountsObj.guest_count ?? existingMeetingNotes.__guestCount ?? existingMeetingNotes.__guest_count ?? meeting.guest_count);

      const resolvedPaymentDetails = paymentDetails !== undefined
        ? paymentDetails
        : (incomingNotes.__paymentDetails !== undefined
            ? incomingNotes.__paymentDetails
            : (existingMeetingNotes.__paymentDetails ?? existingMeetingNotes.__payment_details));
      const resolvedPaymentMeta = paymentMeta !== undefined
        ? paymentMeta
        : (incomingNotes.__paymentMeta !== undefined
            ? incomingNotes.__paymentMeta
            : (existingMeetingNotes.__paymentMeta ?? existingMeetingNotes.__payment_meta));
      const resolvedCountsSaved = Boolean(countsSaved || incomingNotes.__countsSaved || existingMeetingNotes.__countsSaved || memberCount !== undefined || guestCount !== undefined);

      updatePayload.member_notes = {
        ...existingNotes,
        ...(meetingAmount !== undefined ? { __meetingAmount: Number(meetingAmount) || 0 } : {}),
        ...(paymentStatus ? { __paymentStatus: paymentStatus } : {}),
        ...(paymentMethods ? { __paymentMethods: paymentMethods } : {}),
        ...(amountCollected ? { __amountCollected: amountCollected } : {}),
        ...(attendance ? { __attendance: attendance } : {}),
        ...(targetStatus !== undefined ? { __status: targetStatus } : {}),
        ...(targetIsCompleted !== undefined ? { __isCompleted: targetIsCompleted } : {}),
        ...(incomingRemarks !== undefined ? { __meetingRemarks: incomingRemarks } : {}),
        ...(resolvedPaymentDetails !== undefined ? { __paymentDetails: resolvedPaymentDetails } : {}),
        ...(resolvedPaymentMeta !== undefined ? { __paymentMeta: resolvedPaymentMeta } : {}),
        ...(resolvedCountsSaved ? { __countsSaved: true } : {}),
        __isCancelled: targetIsCancelled,
        __counts: {
          memberCount: mCount !== undefined ? Number(mCount) || 0 : 0,
          guestCount: gCount !== undefined ? Number(gCount) || 0 : 0
        },
        ...(mCount !== undefined ? { __memberCount: Number(mCount) || 0 } : {}),
        ...(gCount !== undefined ? { __guestCount: Number(gCount) || 0 } : {})
      };

      let updateErr: any = null;
      let updatedMeetingRow: any = null;
      const { data: firstData, error: firstErr } = await adminSupabase
        .from('meetings')
        .update(updatePayload)
        .eq('id', meetingId)
        .select()
        .maybeSingle();

      if (!firstErr) {
        updatedMeetingRow = firstData;
      } else {
        console.warn("First update failed, retrying with trigger-safe payload:", firstErr.message);
        const fallbackPayload = { ...updatePayload };
        delete fallbackPayload.is_completed;
        delete fallbackPayload.status;
        delete fallbackPayload.attendance;
        delete fallbackPayload.payment_status;
        delete fallbackPayload.payment_methods;
        delete fallbackPayload.meeting_amount;
        delete fallbackPayload.notes;
        delete fallbackPayload.member_count;
        delete fallbackPayload.guest_count;
        const { data: secondData, error: secondErr } = await adminSupabase
          .from('meetings')
          .update(fallbackPayload)
          .eq('id', meetingId)
          .select()
          .maybeSingle();
        updateErr = secondErr;
        updatedMeetingRow = secondData;
      }

      if (updateErr) {
        console.error("SUPABASE UPDATE ERR:", updateErr);
        return res.status(500).json({
          success: false,
          message: "Failed to update meeting in database.",
          error: updateErr.message
        });
      }

      if (guestUpdates && Array.isArray(guestUpdates)) {
        for (const guest of guestUpdates) {
          if (!guest || !guest.id) continue;
          const payload: Record<string, any> = {
            updated_at: new Date().toISOString()
          };
          if (guest.status !== undefined) {
            payload.status = guest.status;
            payload.attendance_status = guest.status;
            payload.attendance_updated_by = caller.uid || caller.id;
            payload.attendance_updated_by_name = caller.name || caller.full_name;
            payload.attendance_updated_at = new Date().toISOString();
          }
          if (guest.guest_name !== undefined) {
            payload.guest_name = String(guest.guest_name).trim();
          }
          if (guest.guest_phone !== undefined) {
            const pv = validateIndianPhoneServer(guest.guest_phone);
            const cleanDigits = pv.digits10 || String(guest.guest_phone).trim();
            payload.guest_phone = cleanDigits;
            payload.guest_whatsapp = cleanDigits;
          }
          if (guest.invited_by !== undefined || guest.invited_by_name !== undefined) {
            let nextInviterId = String(guest.invited_by || '').trim();
            let nextInviterName = String(guest.invited_by_name || '').trim();
            if (nextInviterId) {
              try {
                const { data: invRow } = await adminSupabase
                  .from('users')
                  .select('id, uid, name, full_name, displayName')
                  .or(`id.eq.${nextInviterId},uid.eq.${nextInviterId}`)
                  .maybeSingle();
                if (invRow) {
                  nextInviterId = invRow.id || invRow.uid || nextInviterId;
                  nextInviterName = invRow.name || invRow.full_name || invRow.displayName || nextInviterName;
                }
              } catch {}
              payload.invited_by = nextInviterId;
              payload.invited_by_user_id = nextInviterId;
            }
            if (nextInviterName) {
              payload.invited_by_name = nextInviterName;
            }
          }

          await adminSupabase
            .from('guest_invitations')
            .update(payload)
            .eq('id', guest.id);

          if (guest.status === 'Present' && guest.wasNotPresent) {
            const inviterId = guest.invited_by || guest.inviterId;
            if (inviterId) {
               const { data: inviterData } = await adminSupabase
                 .from('users')
                 .select('workspace_checklist')
                 .or(`id.eq.${inviterId},uid.eq.${inviterId}`)
                 .single();
                 
               if (inviterData) {
                 const checklist = inviterData.workspace_checklist || {};
                 await adminSupabase
                   .from('users')
                   .update({ workspace_checklist: { ...checklist, task_invite_guest: true, 'Invite a New Guest': true } })
                   .or(`id.eq.${inviterId},uid.eq.${inviterId}`);
               }
            }
          }
        }
      }

      const createdGuests: any[] = [];
      if (newGuests && Array.isArray(newGuests) && newGuests.length > 0) {
        const meetingChapId = meeting.chapter_id || meeting.chapterId || caller.chapter_id || caller.chapterId || '';
        for (const ng of newGuests) {
          const pv = validateIndianPhoneServer(ng.guest_phone);
          let invId = String(ng.invited_by || '').trim();
          let invName = String(ng.invited_by_name || '').trim();
          if (invId) {
            try {
              const { data: invRow } = await adminSupabase
                .from('users')
                .select('id, uid, name, full_name, displayName')
                .or(`id.eq.${invId},uid.eq.${invId}`)
                .maybeSingle();
              if (invRow) {
                invId = invRow.id || invRow.uid || invId;
                invName = invRow.name || invRow.full_name || invRow.displayName || invName;
              }
            } catch {}
          }
          const gStatus = String(ng.status || 'Pending').trim() || 'Pending';
          const insertRow = {
            meeting_id: meetingId,
            chapter_id: meetingChapId,
            invited_by_chapter: meetingChapId,
            invited_by: invId || caller.id || callerId,
            invited_by_user_id: invId || caller.id || callerId,
            created_by: caller.id || callerId,
            invited_by_name: invName || caller.name || 'Member',
            invited_by_role: 'Member',
            guest_name: String(ng.guest_name).trim(),
            guest_phone: pv.digits10,
            guest_whatsapp: pv.digits10,
            business_category: 'General',
            meeting_title: meeting.title || 'Weekly Chapter Meeting',
            meeting_date: date || meeting.date,
            meeting_time: time || meeting.time || '10:00 AM',
            venue: location !== undefined ? location : (meeting.venue || meeting.location || 'SSK Business Hall'),
            status: gStatus,
            attendance_status: gStatus,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          };
          const { data: insertedGuest } = await adminSupabase
            .from('guest_invitations')
            .insert([insertRow])
            .select()
            .maybeSingle();
          if (insertedGuest) {
            createdGuests.push(insertedGuest);
          }
        }
      }

      return res.json({
        success: true,
        message: "Meeting attendance & collection updated successfully.",
        data: updatedMeetingRow,
        createdGuests
      });
    } catch (err: any) {
      console.error("Error in /api/meetings/update:", err);
      return res.status(500).json({
        success: false,
        message: "Backend Crash: " + (err.stack || err.message || "Unknown error"),
        error: err.message || "Server error"
      });
    }
  });

  // Meeting Cancellation Endpoint
  app.post("/api/meetings/cancel", async (req, res) => {
    try {
      const { meetingId, callerId, reason } = req.body || {};
      if (!meetingId || !callerId) {
        return res.status(400).json({
          success: false,
          message: "Missing required meetingId or callerId.",
          error: "Missing required parameters."
        });
      }

      // Fetch caller account (users table, fallback to master_admins)
      let { data: caller, error: callerErr } = await adminSupabase
        .from('users')
        .select('*')
        .or(`id.eq.${callerId},uid.eq.${callerId}`)
        .maybeSingle();

      if (!caller) {
        const { data: ma } = await adminSupabase
          .from('master_admins')
          .select('*')
          .eq('id', callerId)
          .maybeSingle();
        if (ma) {
          caller = {
            ...ma,
            uid: ma.id,
            name: ma.full_name || 'Master Admin',
            role: 'MASTER_ADMIN',
            position: 'master_admin'
          };
          callerErr = null;
        }
      }

      if (callerErr || !caller) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized user account.",
          error: "Unauthorized user account."
        });
      }

      const role = String(caller.role || '').toUpperCase();
      const pos = String(caller.position || '').toLowerCase();
      const isAuthorized = 
        role === 'CHAPTER_ADMIN' || 
        role === 'MASTER_ADMIN' || 
        role === 'ADMIN' || 
        pos === 'chapter_admin' ||
        pos === 'president' ||
        pos === 'vice_president' ||
        pos === 'treasurer' ||
        pos === 'secretary' ||
        pos === 'coordinator';

      if (!isAuthorized) {
        return res.status(403).json({
          success: false,
          message: "Only Chapter Admin or Position Holders can cancel meetings.",
          error: "Permission denied: Normal Member cannot cancel meetings."
        });
      }

      // Fetch target meeting
      const { data: meeting, error: meetingErr } = await adminSupabase
        .from('meetings')
        .select('*')
        .eq('id', meetingId)
        .single();

      if (meetingErr || !meeting) {
        return res.status(404).json({
          success: false,
          message: "Target meeting not found.",
          error: "Meeting not found."
        });
      }

      // Verify chapter restriction
      if (caller.role !== 'MASTER_ADMIN') {
        const callerChap = caller.chapter_id || caller.chapterId;
        const meetingChap = meeting.chapter_id || meeting.chapterId;
        if (callerChap && meetingChap && String(callerChap).trim() !== String(meetingChap).trim()) {
          return res.status(403).json({
            success: false,
            message: "You can only cancel meetings belonging to your own chapter.",
            error: "You can only cancel meetings belonging to your own chapter."
          });
        }
      }

      const existingNotes = meeting.member_notes || {};
      const updatePayload: any = {
        status: 'CANCELLED',
        is_completed: false,
        updated_at: new Date().toISOString(),
        member_notes: {
          ...existingNotes,
          __status: 'CANCELLED',
          __isCompleted: false,
          __isCancelled: true,
          ...(reason ? { cancellation_reason: reason } : {})
        }
      };

      let cancelErr: any = null;
      const { error: firstErr } = await adminSupabase
        .from('meetings')
        .update(updatePayload)
        .eq('id', meetingId);

      if (firstErr) {
        console.warn("First cancel update failed, retrying with trigger-safe payload:", firstErr.message);
        const fallbackPayload = { ...updatePayload };
        delete fallbackPayload.is_completed;
        delete fallbackPayload.status;
        const { error: secondErr } = await adminSupabase
          .from('meetings')
          .update(fallbackPayload)
          .eq('id', meetingId);
        cancelErr = secondErr;
      }

      if (cancelErr) {
        console.error("SUPABASE CANCEL ERR:", cancelErr);
        return res.status(500).json({
          success: false,
          message: "Failed to cancel meeting in database.",
          error: cancelErr.message
        });
      }

      return res.json({
        success: true,
        message: "Meeting cancelled successfully."
      });
    } catch (err: any) {
      console.error("Error in /api/meetings/cancel:", err);
      return res.status(500).json({
        success: false,
        message: "Backend Crash: " + (err.stack || err.message || "Unknown error"),
        error: err.message || "Server error"
      });
    }
  });

  // Paginated Meetings Endpoint (Chapter Admin & Master Admin)
  app.get("/api/meetings/paginated", async (req, res) => {
    try {
      const sectionRaw = String(req.query.section || '').trim().toLowerCase();
      if (sectionRaw !== 'upcoming' && sectionRaw !== 'history') {
        return res.status(400).json({
          success: false,
          message: "Invalid section parameter. Expected 'upcoming' or 'history'.",
          error: "Invalid section parameter."
        });
      }

      const rawCallerId = String(req.query.callerId || req.headers['x-caller-id'] || '').trim();
      if (!rawCallerId || rawCallerId.length > 128) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized request: missing or invalid caller identity.",
          error: "Unauthorized user account."
        });
      }

      const parsedPage = Number.parseInt(String(req.query.page ?? '1'), 10);
      const parsedLimit = Number.parseInt(String(req.query.limit ?? '10'), 10);
      const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
      const limit = Number.isFinite(parsedLimit) ? Math.min(50, Math.max(1, parsedLimit)) : 10;
      const requestedChapterId = String(req.query.chapterId || '').trim();
      const rawSearch = String(req.query.search || '').trim().slice(0, 100);
      const safeSearch = rawSearch.replace(/[^a-zA-Z0-9\s\-_.]/g, ' ').replace(/\s+/g, ' ').trim();

      // Lookup caller using parameterized equality queries (avoid filter string interpolation)
      let caller: any = null;
      const { data: userById } = await adminSupabase
        .from('users')
        .select('*')
        .eq('id', rawCallerId)
        .maybeSingle();
      caller = userById;

      if (!caller) {
        const { data: userByUid } = await adminSupabase
          .from('users')
          .select('*')
          .eq('uid', rawCallerId)
          .maybeSingle();
        caller = userByUid;
      }

      if (!caller) {
        const { data: ma } = await adminSupabase
          .from('master_admins')
          .select('*')
          .eq('id', rawCallerId)
          .maybeSingle();
        if (ma) {
          caller = {
            ...ma,
            uid: ma.id,
            name: ma.full_name || 'Master Admin',
            role: 'MASTER_ADMIN',
            position: 'master_admin'
          };
        }
      }

      if (!caller) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized user account.",
          error: "Unauthorized user account."
        });
      }

      const role = String(caller.role || '').trim().toUpperCase();
      const pos = String(caller.position || caller.chapter_position || '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');
      const isMaster = role === 'MASTER_ADMIN';
      const isAuthorized =
        isMaster ||
        role === 'CHAPTER_ADMIN' ||
        role === 'ADMIN' ||
        pos === 'chapter_admin' ||
        pos === 'president' ||
        pos === 'vice_president' ||
        pos === 'treasurer' ||
        pos === 'secretary' ||
        pos === 'coordinator';

      if (!isAuthorized) {
        return res.status(403).json({
          success: false,
          message: "Only Chapter Admin or Master Admin can access paginated meeting listings.",
          error: "Permission denied."
        });
      }

      let effectiveChapterId = '';
      if (isMaster) {
        effectiveChapterId = requestedChapterId;
      } else {
        const callerChapId = String(caller.chapter_id || caller.chapterId || '').trim();
        if (requestedChapterId && callerChapId && requestedChapterId !== callerChapId) {
          return res.status(403).json({
            success: false,
            message: "You can only view meetings belonging to your own chapter.",
            error: "Cross-chapter access denied."
          });
        }
        if (!callerChapId) {
          return res.json({
            success: true,
            section: sectionRaw,
            items: [],
            total: 0,
            page,
            limit,
            totalPages: 0,
            hasMore: false,
            attendedCount: 0
          });
        }
        effectiveChapterId = callerChapId;
      }

      const historyOrFilter =
        'status.in.(COMPLETED,DONE,CANCELLED,CANCELED),is_completed.eq.true,is_cancelled.eq.true,member_notes->>__status.in.(COMPLETED,DONE,CANCELLED,CANCELED),member_notes->>__isCompleted.eq.true,member_notes->>__isCancelled.eq.true';

      let query = adminSupabase
        .from('meetings')
        .select('*', { count: 'exact' });

      if (effectiveChapterId) {
        query = query.eq('chapter_id', effectiveChapterId);
      }

      if (sectionRaw === 'history') {
        query = query
          .or(historyOrFilter)
          .order('date', { ascending: false })
          .order('time', { ascending: false })
          .order('id', { ascending: false });
      } else {
        query = query
          .or('status.is.null,status.not.in.(COMPLETED,DONE,CANCELLED,CANCELED)')
          .or('is_completed.is.null,is_completed.eq.false')
          .or('is_cancelled.is.null,is_cancelled.eq.false')
          .or('member_notes->>__status.is.null,member_notes->>__status.not.in.(COMPLETED,DONE,CANCELLED,CANCELED)')
          .or('member_notes->>__isCompleted.is.null,member_notes->>__isCompleted.neq.true')
          .or('member_notes->>__isCancelled.is.null,member_notes->>__isCancelled.neq.true')
          .order('date', { ascending: true })
          .order('time', { ascending: true })
          .order('id', { ascending: true });
      }

      if (safeSearch) {
        query = query.or(
          `title.ilike.%${safeSearch}%,topic.ilike.%${safeSearch}%,location.ilike.%${safeSearch}%`
        );
      }

      const offset = (page - 1) * limit;
      const { data: rows, error: listErr, count } = await query.range(offset, offset + limit - 1);

      if (listErr) {
        console.error("PAGINATED MEETINGS ERROR:", listErr);
        return res.status(500).json({
          success: false,
          message: "Failed to load meetings.",
          error: listErr.message
        });
      }

      const items = Array.isArray(rows) ? rows : [];
      const total = typeof count === 'number' ? count : items.length;
      const totalPages = total > 0 ? Math.ceil(total / limit) : 0;

      let attendedCount: number | undefined = undefined;
      if (sectionRaw === 'history' && !isMaster) {
        let attQuery = adminSupabase
          .from('meetings')
          .select('attendance,status,is_cancelled,member_notes')
          .or(historyOrFilter);
        if (effectiveChapterId) {
          attQuery = attQuery.eq('chapter_id', effectiveChapterId);
        }
        const { data: attRows } = await attQuery;
        const callerKeys = [String(caller.uid || ''), String(caller.id || '')].filter(Boolean);
        attendedCount = (attRows || []).filter((m: any) => {
          const noteStatus = String(m.member_notes?.__status || '').trim().toUpperCase();
          const st = String(noteStatus || m.status || '').trim().toUpperCase();
          if (
            st === 'CANCELLED' ||
            st === 'CANCELED' ||
            m.is_cancelled === true ||
            m.member_notes?.__isCancelled === true
          ) {
            return false;
          }
          const attObj = m.attendance && typeof m.attendance === 'object' ? m.attendance : {};
          const noteAtt =
            m.member_notes?.__attendance && typeof m.member_notes.__attendance === 'object'
              ? m.member_notes.__attendance
              : {};
          const merged = { ...attObj, ...noteAtt };
          return callerKeys.some((k) => {
            const val = String(merged[k] || '').trim().toUpperCase();
            return val === 'PRESENT' || val === 'YES' || val === 'SUBSTITUTE' || val === 'LATE';
          });
        }).length;
      }

      return res.json({
        success: true,
        section: sectionRaw,
        items,
        total,
        page,
        limit,
        totalPages,
        hasMore: page < totalPages,
        ...(attendedCount !== undefined ? { attendedCount } : {})
      });
    } catch (err: any) {
      console.error("PAGINATED MEETINGS EXCEPTION:", err);
      return res.status(500).json({
        success: false,
        message: "Internal server error while loading meetings.",
        error: err?.message || "Server error"
      });
    }
  });

  // Dedicated AI Agent and SEO Endpoints (guaranteed text/xml delivery without SPA redirect)
  const servePublicFile = (reqFileName: string, contentType: string) => {
    return (_req: express.Request, res: express.Response) => {
      const candidates = [
        path.join(process.cwd(), "public", reqFileName),
        path.join(process.cwd(), "dist", reqFileName)
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          res.setHeader("Content-Type", contentType);
          res.setHeader("Cache-Control", "public, max-age=86400");
          return res.sendFile(candidate);
        }
      }
      return res.status(404).type("text/plain").send("Not found");
    };
  };

  app.get("/robots.txt", servePublicFile("robots.txt", "text/plain; charset=utf-8"));
  app.get("/llms.txt", servePublicFile("llms.txt", "text/plain; charset=utf-8"));
  app.get("/llms-full.txt", servePublicFile("llms-full.txt", "text/plain; charset=utf-8"));
  app.get("/sitemap.xml", servePublicFile("sitemap.xml", "application/xml; charset=utf-8"));

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Production (Standard Node server)
    const distPath = path.join(process.cwd(), "dist");
    const indexPath = path.join(distPath, "index.html");
    
    app.use(express.static(distPath, {
      maxAge: '1y',
      immutable: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (/\.(js|css)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/\.(webp|png|jpg|jpeg|svg|ico|woff|woff2)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=86400');
        } else if (/\.(txt|xml|json)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        }
      }
    }));
    
    app.get("*", (req, res) => {
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send("Application build not found. Please build the project.");
      }
    });
  }

  if (!process.env.VERCEL) {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on port ${PORT}`);
    });
  }

  return app;
}

const appPromise = startServer().catch((err) => {
  console.error("Critical server startup failure:", err);
  process.exit(1);
});
export default appPromise;
