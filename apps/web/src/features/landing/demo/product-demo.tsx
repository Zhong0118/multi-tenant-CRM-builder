"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";

import { LogoMark } from "../logo-mark";
import { AiScenario } from "./ai-scenario";
import {
  ADMIN,
  DEMO_COMPANY,
  INITIAL_TASKS,
  STAFF,
  type NewTask,
  type Viewer,
} from "./demo-data";
import { FollowUpScenario } from "./follow-up-scenario";
import { ImportScenario } from "./import-scenario";
import { PoolScenario, type Stage } from "./pool-scenario";
import { TeamScenario } from "./team-scenario";
import styles from "./demo.module.css";

export type ScenarioId = "import" | "pool" | "follow-up" | "team" | "ai";

interface Scenario {
  id: ScenarioId;
  label: string;
  short: string;
  summary: string;
  module: string;
  viewer: Viewer;
}

export const SCENARIOS: Scenario[] = [
  {
    id: "import",
    label: "导入与整理",
    short: "导入",
    summary: "把 Excel 名单导进客户表，先检查再写入。",
    module: "客户 · 导入",
    viewer: ADMIN,
  },
  {
    id: "pool",
    label: "分配与领取",
    short: "领取",
    summary: "线索放进公海，领取后限时联系。",
    module: "客户 · 线索公海",
    viewer: STAFF,
  },
  {
    id: "follow-up",
    label: "跟进与提醒",
    short: "跟进",
    summary: "今天要做什么、什么到期，打开就知道。",
    module: "我的工作台",
    viewer: STAFF,
  },
  {
    id: "team",
    label: "团队进展",
    short: "团队",
    summary: "从预计金额查到每一笔商机，再安排团队任务。",
    module: "数据分析与团队动态",
    viewer: ADMIN,
  },
  {
    id: "ai",
    label: "AI 问答",
    short: "AI 问答",
    summary: "预设问答演示，确认后才模拟写入。",
    module: "AI 助手",
    viewer: STAFF,
  },
];

const SIDE_LAYOUT = "(min-width: 1024px)";

function subscribeLayout(onChange: () => void) {
  const media = window.matchMedia(SIDE_LAYOUT);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function ProductDemo() {
  const [active, setActive] = useState(0);
  const [resetKey, setResetKey] = useState(0);
  const [touched, setTouched] = useState(false);
  const [importedToPool, setImportedToPool] = useState(false);
  const [tasks, setTasks] = useState(INITIAL_TASKS);
  const [poolStage, setPoolStage] = useState<Stage>("pool");
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const vertical = useSyncExternalStore(
    subscribeLayout,
    () => window.matchMedia(SIDE_LAYOUT).matches,
    () => true,
  );
  const scenario = SCENARIOS[active];

  const touch = useCallback(() => setTouched(true), []);

  useEffect(() => {
    function openLinkedScenario() {
      const index = SCENARIOS.findIndex(
        ({ id }) => window.location.hash === `#try-${id}`,
      );
      if (index < 0) return;
      setActive(index);
      tabRefs.current[index]?.focus({ preventScroll: true });
    }
    openLinkedScenario();
    window.addEventListener("hashchange", openLinkedScenario);
    return () => window.removeEventListener("hashchange", openLinkedScenario);
  }, []);

  const select = (index: number, focus = false) => {
    const next = (index + SCENARIOS.length) % SCENARIOS.length;
    if (window.location.hash === `#try-${scenario.id}`) {
      window.history.replaceState(
        window.history.state,
        "",
        `#try-${SCENARIOS[next].id}`,
      );
    }
    setActive(next);
    if (focus) tabRefs.current[next]?.focus();
  };

  function openScenario(id: ScenarioId) {
    select(
      SCENARIOS.findIndex((item) => item.id === id),
      true,
    );
  }

  function openImportedLeads() {
    setPoolStage("pool");
    openScenario("pool");
  }

  function completeTask(id: number) {
    setTasks((current) =>
      current.map((task) => (task.id === id ? { ...task, done: true } : task)),
    );
  }

  function scheduleTask(task: NewTask) {
    setTasks((current) => [...current, { ...task, id: current.length + 1 }]);
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const keys: Record<string, number> = {
      ArrowRight: active + 1,
      ArrowDown: active + 1,
      ArrowLeft: active - 1,
      ArrowUp: active - 1,
      Home: 0,
      End: SCENARIOS.length - 1,
    };
    if (!(event.key in keys)) return;
    event.preventDefault();
    select(keys[event.key], true);
  };

  const reset = () => {
    setResetKey((key) => key + 1);
    setImportedToPool(false);
    setTasks(INITIAL_TASKS);
    setPoolStage("pool");
    setTouched(false);
    tabRefs.current[active]?.focus();
  };

  return (
    <div className={styles.demo}>
      {/* Native fragment navigation also runs on repeat clicks, when there is
          no hashchange event. All links should land at the top of the example. */}
      {SCENARIOS.map(({ id }) => (
        <span key={id} id={`try-${id}`} className={styles.target} aria-hidden />
      ))}
      <div className={styles.picker}>
        <div
          role="tablist"
          aria-label="使用场景"
          aria-orientation={vertical ? "vertical" : "horizontal"}
          className={styles.tabs}
        >
          {SCENARIOS.map((item, index) => (
            <button
              key={item.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              id={`scenario-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={index === active}
              aria-controls={`scenario-panel-${item.id}`}
              tabIndex={index === active ? 0 : -1}
              className={styles.tab}
              onClick={() => select(index)}
              onKeyDown={onKeyDown}
            >
              <span className={styles.tabNo} aria-hidden="true">
                {index + 1}
              </span>
              <span className={styles.tabText}>
                <span className={styles.tabLabel}>{item.label}</span>
                <span className={styles.shortLabel}>{item.short}</span>
                <span className={styles.tabSummary}>{item.summary}</span>
              </span>
            </button>
          ))}
        </div>
        <div className={styles.pickerFoot}>
          <p>{DEMO_COMPANY}为虚构公司。操作只在本页生效，刷新后清空。</p>
          <button
            type="button"
            className={styles.resetButton}
            onClick={reset}
            disabled={!touched}
          >
            重置演示
          </button>
        </div>
      </div>

      <div className={styles.window}>
        <div className={styles.windowBar}>
          <span className={styles.windowBrand}>
            <LogoMark className={styles.windowMark} />
            {DEMO_COMPANY}
          </span>
          <span className={styles.windowPath} aria-hidden="true">
            {scenario.module}
          </span>
          <span className={styles.windowUser}>
            <span className={styles.avatar} aria-hidden="true">
              {scenario.viewer.name.slice(0, 1)}
            </span>
            {scenario.viewer.name}
            <small>
              {scenario.viewer.role === "admin" ? "公司管理员" : "员工"}
            </small>
          </span>
        </div>
        {/* Every scenario stays mounted so what a visitor did in one is
              still there when they come back. Reset remounts them all. */}
        <div className={styles.stage} key={resetKey}>
          {SCENARIOS.map((item, index) => (
            <section
              key={item.id}
              id={`scenario-panel-${item.id}`}
              role="tabpanel"
              aria-labelledby={`scenario-tab-${item.id}`}
              hidden={index !== active}
              className={styles.panel}
            >
              {item.id === "import" ? (
                <ImportScenario
                  onTouch={touch}
                  onImported={setImportedToPool}
                  onOpenPool={openImportedLeads}
                />
              ) : item.id === "pool" ? (
                <PoolScenario
                  onTouch={touch}
                  importedToPool={importedToPool}
                  tab={index === active ? poolStage : "pool"}
                  onStageChange={setPoolStage}
                />
              ) : item.id === "follow-up" ? (
                <FollowUpScenario
                  tasks={tasks}
                  onComplete={completeTask}
                  onSchedule={scheduleTask}
                  onTouch={touch}
                />
              ) : item.id === "team" ? (
                <TeamScenario onTouch={touch} />
              ) : (
                <AiScenario
                  tasks={tasks}
                  onSchedule={scheduleTask}
                  onOpenFollowUps={() => openScenario("follow-up")}
                  onTouch={touch}
                />
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
