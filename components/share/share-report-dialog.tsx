"use client";

/**
 * The Report form on `/s/` (P4.2e), a lazy chunk loaded when the reader
 * clicks Report: one reason and an optional email address, sent to the
 * share server's report endpoint. Never sends the link's secret. If the
 * server can't take it (sharing off, unreachable), it offers email instead.
 */
import { type FormEvent, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { getHocuspocusWsUrl } from "@/lib/hocuspocus";
import { hocusHttpOrigin } from "@/lib/sharing/hocus-http-origin";
import {
  type ShareReportOutcome,
  sendShareReport,
} from "@/lib/sharing/share-report-client";
import {
  parseReportContact,
  SHARE_REPORT_CONTACT_MAX,
  SHARE_REPORT_REASONS,
  type ShareReportReason,
} from "@/lib/sharing/share-report-reasons";
import { PRIVACY_CONTACT } from "@/lib/site-config";

import { shareReportHref } from "./share-report";

export const SHARE_REPORT_COPY = {
  title: "Report this document",
  description:
    "Tell the operator of this site what is wrong. The report includes this document's id, never its link.",
  reason: "Reason",
  contact: "Your email (optional)",
  contactHint: "Only if you'd like a reply.",
  contactInvalid: "Enter an email address, or leave it empty.",
  send: "Send report",
  sending: "Sending…",
  sent: "Thanks. The operator will review this document.",
  rateLimited: "Too many reports right now. Try again in an hour, or",
  failed: "The report couldn't be sent.",
  email: "Email the operator instead",
} as const;

type Phase = "form" | "sending" | ShareReportOutcome;

export function ShareReportDialog({
  shareId,
  threadId,
  open,
  onOpenChange,
}: {
  shareId: string;
  threadId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState<ShareReportReason | null>(null);
  const [contact, setContact] = useState("");
  const [contactInvalid, setContactInvalid] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const formId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason || phase === "sending") return;
    if (parseReportContact(contact) === undefined) {
      setContactInvalid(true);
      return;
    }
    const origin = hocusHttpOrigin(getHocuspocusWsUrl());
    if (!origin) {
      setPhase("failed");
      return;
    }
    setPhase("sending");
    setPhase(
      await sendShareReport(origin, shareId, { reason, contact, threadId }),
    );
  }

  const done =
    phase === "sent" || phase === "rate_limited" || phase === "failed";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="share-report-dialog">
        <DialogHeader>
          <DialogTitle>{SHARE_REPORT_COPY.title}</DialogTitle>
          <DialogDescription>{SHARE_REPORT_COPY.description}</DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="share-report-result" role="status">
            {phase === "sent" && <p>{SHARE_REPORT_COPY.sent}</p>}
            {(phase === "rate_limited" || phase === "failed") && (
              // The server's limits can be filled by others: email always works.
              <p>
                {phase === "failed"
                  ? SHARE_REPORT_COPY.failed
                  : SHARE_REPORT_COPY.rateLimited}{" "}
                <a
                  href={shareReportHref(shareId, PRIVACY_CONTACT.email)}
                  rel="noreferrer"
                >
                  {phase === "failed"
                    ? SHARE_REPORT_COPY.email
                    : SHARE_REPORT_COPY.email.toLowerCase()}
                </a>
                {phase === "failed" ? "" : "."}
              </p>
            )}
          </div>
        ) : (
          <form
            id={formId}
            className="share-report-form"
            noValidate
            onSubmit={submit}
          >
            <fieldset>
              <legend>{SHARE_REPORT_COPY.reason}</legend>
              {SHARE_REPORT_REASONS.map((option) => (
                <label key={option.code} className="share-report-reason">
                  <input
                    type="radio"
                    name="reason"
                    value={option.code}
                    checked={reason === option.code}
                    onChange={() => setReason(option.code)}
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
            <div className="share-report-contact">
              <label htmlFor={`${formId}-contact`}>
                {SHARE_REPORT_COPY.contact}
              </label>
              <Input
                id={`${formId}-contact`}
                type="email"
                autoComplete="email"
                maxLength={SHARE_REPORT_CONTACT_MAX}
                value={contact}
                aria-invalid={contactInvalid || undefined}
                aria-describedby={`${formId}-hint`}
                onChange={(event) => {
                  setContact(event.target.value);
                  setContactInvalid(false);
                }}
              />
              <span id={`${formId}-hint`} className="share-report-hint">
                {contactInvalid
                  ? SHARE_REPORT_COPY.contactInvalid
                  : SHARE_REPORT_COPY.contactHint}
              </span>
            </div>
          </form>
        )}
        {!done && (
          <DialogFooter>
            <Button
              type="submit"
              form={formId}
              disabled={!reason || phase === "sending"}
            >
              {phase === "sending"
                ? SHARE_REPORT_COPY.sending
                : SHARE_REPORT_COPY.send}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
