import { createContext } from "react";
import type { RuntimeView } from "@pios/contracts";

/** Only channel labels are needed by nested receipts and the memory model picker. */
export const ChannelDirectory = createContext<Pick<RuntimeView, "channels"> | null>(null);
