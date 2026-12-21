import { useState } from "react";
import { Button, Toast } from "./controls";
import type { SettingsPatch } from "@beacon/model";
import { useView } from "./store";

/** What every error report holds and leaves out: the first-run notice and Settings › General say the same. */
export const ERROR_REPORTS_TEXT =
  "Sends what broke and where in Beacon's code. Never your files, their names, folders or keys.";

/** What usage reports hold and leave out: the first-run notice and Settings › General say the same. */
export const USAGE_REPORTS_TEXT = "Sends how often each feature is used each day, yours and your AI's apart, to know what to improve or cut. Never your work or what you type.";

/**
 * The first-run notice that error and usage reports are on (release builds), until it is answered: OK, or Turn Off.
 * One notice for whichever isn't answered yet (usage alone for someone who answered error reports before it came).
 */
export function ErrorReportsNotice({ host }: { host: { setAppSettings(patch: SettingsPatch): void } }) {
  const errors = useView((v) => !!v.init?.errorReportsNotice);
  const usage = useView((v) => !!v.init?.usageReportsNotice);
  const [answered, setAnswered] = useState(false);
  if ((!errors && !usage) || answered) return null;
  const answer = (on: boolean) => {
    host.setAppSettings({
      ...(errors ? { errorReportsNoticed: true, ...(on ? {} : { errorReports: false }) } : {}),
      ...(usage ? { usageReportsNoticed: true, ...(on ? {} : { usageReports: false }) } : {}),
    });
    setAnswered(true);
  };
  return (
    <Toast title={errors && usage ? "Error and usage reports" : errors ? "Error reports" : "Usage reports"} done={false}>
      <div className="flex flex-col gap-2" data-error-reports-notice>
        {errors && <span className="text-text">{usage ? `Error reports: ${ERROR_REPORTS_TEXT}` : ERROR_REPORTS_TEXT}</span>}
        {usage && <span className="text-text" data-usage-reports-notice>{errors ? `Usage reports: ${USAGE_REPORTS_TEXT}` : USAGE_REPORTS_TEXT}</span>}
        <span className="text-text-muted">Turn off here or in Settings › General.</span>
        <div className="flex justify-end gap-2">
          <Button onClick={() => answer(false)} data-error-reports-off>
            Turn Off
          </Button>
          <Button look="primary" onClick={() => answer(true)} data-error-reports-ok>
            OK
          </Button>
        </div>
      </div>
    </Toast>
  );
}
