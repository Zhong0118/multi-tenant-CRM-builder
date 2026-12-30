"use client";

import { Modal } from "antd";
import { PhoneOutlined } from "@ant-design/icons";
import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { NavItemRenderState } from "@/components/layout/sidebar";
import type { CallQueue } from "./call-queue";
import type { CallTarget } from "./call-dialog";
import { useTelephonyRuntime } from "./use-telephony";

export type PhoneIntent =
  | CallTarget
  | CallQueue
  | "manual"
  | { resumeId: string }
  | { manualPhone: string };
interface PhoneDraft {
  objectCode: string;
  fieldKey: string;
  phone: string;
  callId: string;
}
interface WorkspacePhoneState {
  intent: PhoneIntent | null;
  session: number;
  next: () => void;
  minimized: boolean;
  minimize: (value: boolean) => void;
  open: (target: PhoneIntent) => void;
  close: () => void;
  dirty: boolean;
  setDirty: (value: boolean) => void;
  draft?: PhoneDraft;
  startRecord: (draft: PhoneDraft) => void;
  finishRecord: () => void;
}

const Context = createContext<WorkspacePhoneState | null>(null);
export const useWorkspacePhone = () => useContext(Context);

export function PhoneWorkspace({ children }: { children: ReactNode }) {
  const [confirmation, holder] = Modal.useModal();
  const [session, setSession] = useState(0);
  const [intent, setIntent] = useState<PhoneIntent | null>(null);
  const [minimized, minimize] = useState(false);
  const [draft, setDraft] = useState<PhoneDraft>();
  const [dirty, setDirty] = useState(false);
  // An asynchronous completion may advance after a new draft was started.
  const latestDirty = useRef(false);
  // Closing the panel hands the keyboard back to what opened it.
  const opener = useRef<Element | null>(null);
  function change(next: PhoneIntent | null) {
    function commit() {
      latestDirty.current = false;
      setDirty(false);
      setDraft(undefined);
      minimize(false);
      setSession((current) => current + 1);
      setIntent(next);
      if (!next && opener.current instanceof HTMLElement)
        opener.current.focus({ preventScroll: true });
    }
    if (!latestDirty.current) return commit();
    confirmation.confirm({
      title: "放弃未保存的通话纪要？",
      okText: "放弃纪要",
      cancelText: "继续编辑",
      okButtonProps: { danger: true },
      onOk: commit,
    });
  }
  return (
    <Context.Provider
      value={{
        intent,
        session,
        next: () => change("manual"),
        minimized,
        minimize,
        draft,
        dirty,
        setDirty(value) {
          latestDirty.current = value;
          setDirty(value);
        },
        open(target) {
          if (!intent) opener.current = document.activeElement;
          if (target === "manual" && intent === "manual") minimize(false);
          else change(target);
        },
        close: () => change(null),
        startRecord(value) {
          setDraft(value);
          minimize(true);
        },
        finishRecord() {
          setDraft(undefined);
          minimize(false);
        },
      }}
    >
      {holder}
      {children}
    </Context.Provider>
  );
}

export function PhoneShortcut({
  tenantCode,
  nav,
}: {
  tenantCode: string;
  nav: NavItemRenderState;
}) {
  const phone = useWorkspacePhone();
  const { data } = useTelephonyRuntime(tenantCode);
  if (!phone || !data?.allowManual) return null;
  return (
    <button
      type="button"
      className={nav.className}
      title="手动拨号"
      aria-label="手动拨号"
      onClick={() => {
        nav.onNavigate();
        phone.open("manual");
      }}
    >
      <span className={nav.iconClassName}>
        <PhoneOutlined />
      </span>
      {!nav.collapsed && <span className={nav.labelClassName}>手动拨号</span>}
    </button>
  );
}
