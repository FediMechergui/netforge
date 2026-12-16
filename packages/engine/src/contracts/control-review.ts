/** Learner-visible, read-only observations and measurements from a contained control review. */
export interface ControlStudy {
  id: string;
  title: string;
  mandate: string;
  unit: string;
  choices: Record<string, string>;
  controls: { id: string; label: string }[];
  observations: { id: string; time: string; detail: string; offered: number }[];
  capacity?: number;
}
export interface ControlTrial {
  controls: string[];
  rows: { id: string; before: number; after: number; cause: string }[];
}
export interface ControlReport {
  format: 'netforge.control-review/1';
  study: string;
  source: ControlStudy;
  sourceSha256: string;
  reviewer: string;
  at: number;
  classifications: string[];
  trial: ControlTrial;
  rationale: string;
  sha256: string;
}
export interface ControlReviewView {
  study: ControlStudy;
  baseline: ControlTrial;
  report?: ControlReport;
  warning?: string;
}
