import { createContext } from "react";
import type { ChannelNames } from "../api/catalog.ts";

/** Channel and account display labels for nested receipts and the memory model picker. */
export const ChannelDirectory = createContext<ChannelNames | null>(null);
