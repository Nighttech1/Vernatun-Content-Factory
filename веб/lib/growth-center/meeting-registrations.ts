import type { Fact } from "./meeting-facts";
import type { z } from "zod";
import type { registrationRow } from "./meeting-registrations-server";

export type RegistrationRow = z.infer<typeof registrationRow>;
export type RegistrationMonth = {
  month: string;
  generatedAt: string;
  stale: boolean;
  attendance?: Fact[];
  attendanceOffline?:boolean;
  rows: RegistrationRow[];
};
