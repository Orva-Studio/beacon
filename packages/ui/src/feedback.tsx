import { useState } from "react";
import { Button, Check, Modal, TextArea, TextInput } from "./controls";
import { replica, useView } from "./store";

export interface FeedbackHost {
  /** The diagnostics report feedback would send, for the tester to read first. */
  feedbackDiagnostics(): Promise<string>;
  sendFeedback(feedback: { message: string; email?: string; diagnostics: boolean; screenshot: boolean }): Promise<{ ok: boolean; error?: string }>;
}

/**
 * Help › Send Feedback…: what happened or what they'd like, sent to Orva with the diagnostics report (on, readable
 * first), an optional email for an answer, and the window's picture only if ticked (it can show their footage).
 */
export function FeedbackUi({ host }: { host: FeedbackHost }) {
  const open = useView((v) => v.feedback);
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [diagnostics, setDiagnostics] = useState(true);
  const [screenshot, setScreenshot] = useState(false);
  const [report, setReport] = useState<string>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  if (!open) return null;
  const close = () => {
    replica.feedback(undefined);
    setMessage("");
    setReport(undefined);
    setError(undefined);
    setSent(false);
    setScreenshot(false);
  };
  const send = async () => {
    setSending(true);
    setError(undefined);
    const r = await host.sendFeedback({ message: message.trim(), ...(email.trim() ? { email: email.trim() } : {}), diagnostics, screenshot: screenshot && open.screenshot }).catch(() => ({ ok: false, error: "It didn't send. Try again in a moment." }));
    setSending(false);
    if (r.ok) setSent(true);
    else setError(r.error);
  };
  if (sent)
    return (
      // Its own dialog, not the form's changed: a new one takes the keys (the focused Send button is gone).
      <Modal key="sent" title="Thank You" width={420} onClose={close} onEnter={close}>
        <p className="text-body text-text" data-feedback-sent>
          Your feedback is on its way to the Beacon team.{email.trim() ? " We'll reply by email." : ""}
        </p>
        <div className="mt-5 flex justify-end">
          <Button look="primary" onClick={close}>
            Done
          </Button>
        </div>
      </Modal>
    );
  return (
    <Modal key="form" title="Send Feedback" width={480} onClose={close}>
      <div className="flex flex-col gap-3" data-feedback>
        <TextArea
          rows={6}
          autoFocus
          placeholder="What happened, or what would make Beacon better?"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          data-feedback-message
        />
        <TextInput type="email" placeholder="Your email, if you'd like a reply (optional)" value={email} onChange={(e) => setEmail(e.target.value)} data-feedback-email />
        <span className="-mt-1 text-caption text-text-faint" data-feedback-anonymous>
          {email.trim() ? "Sent with your email, so we can reply." : "Sent anonymously: nothing says who you are unless you add your email."}
        </span>
        <div className="flex items-center gap-3">
          <Check label="Include diagnostics" checked={diagnostics} onChange={setDiagnostics} data-feedback-diagnostics />
          {diagnostics && (
            <button
              type="button"
              className="cursor-pointer text-label text-accent underline-offset-2 hover:underline"
              onClick={() => (report === undefined ? void host.feedbackDiagnostics().then(setReport, () => setReport("")) : setReport(undefined))}
              data-feedback-show
            >
              {report === undefined ? "See what's sent" : "Hide"}
            </button>
          )}
        </div>
        {diagnostics && report !== undefined && (
          <pre className="max-h-48 overflow-auto rounded-md bg-groove p-2 text-caption whitespace-pre-wrap text-text-muted" data-feedback-report>
            {report || "The report couldn't be read."}
          </pre>
        )}
        <Check
          label={open.screenshot ? "Include a screenshot of this window" : "Include a screenshot (needs Screen Recording)"}
          checked={screenshot && open.screenshot}
          disabled={!open.screenshot}
          onChange={setScreenshot}
          data-feedback-screenshot
        />
        <span className="text-caption text-text-faint">Diagnostics are Beacon's version, your Mac and its recent log, with your file and folder names removed. A screenshot can show your footage.</span>
        {error && (
          <span className="text-label text-danger" data-feedback-error>
            {error}
          </span>
        )}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={close}>Cancel</Button>
        <Button look="primary" disabled={!message.trim() || sending} onClick={() => void send()} data-feedback-send>
          {sending ? "Sending…" : "Send"}
        </Button>
      </div>
    </Modal>
  );
}
