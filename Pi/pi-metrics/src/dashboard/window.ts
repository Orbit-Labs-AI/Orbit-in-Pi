/** Where the dashboard is shown: in a pane of Rex, or over Pi. */
export interface DashboardWindow {
  readonly kind: "rex" | "overlay";
  readonly closed: boolean;
  /** Whether it is still there; the user can close a pane without Pi. */
  alive(): Promise<boolean>;
  focus(): Promise<boolean>;
  /** Gives it this share of Pi's space, from 0 to 1. */
  resize(share: number): Promise<boolean>;
  /** Whether it is gone. Closing it again tries once more. */
  close(): Promise<boolean>;
}
