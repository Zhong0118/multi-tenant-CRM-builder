"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";

import {
  ImportOutlined,
  TeamOutlined,
  ScheduleOutlined,
  BranchesOutlined,
  ApartmentOutlined,
  FormOutlined,
  LinkOutlined,
  FilterOutlined,
  FileTextOutlined,
  BarChartOutlined,
  ArrowRightOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { AiSparkIcon } from "../landing-icons";
import { BuilderPreview } from "../builder-preview";
import { TablePreview } from "../table-preview";
import { TemplateScenario } from "./template-scenario";
import { DesignScenario } from "./design-scenario";
import { WorkflowScenario } from "./workflow-scenario";
import { SalesAiScenario } from "./sales-ai-scenario";
import { DailyScenario, type Report } from "./daily-scenario";
import { LogoMark } from "../logo-mark";
import { AiScenario, type AiExample, type Question } from "./ai-scenario";
import {
  ADMIN,
  DEMO_COMPANY,
  INITIAL_TASKS,
  STAFF,
  type NewTask,
  type Lead,
} from "./demo-data";
import { FollowUpScenario } from "./follow-up-scenario";
import { ImportScenario } from "./import-scenario";
import { PoolScenario, type Stage } from "./pool-scenario";
import { TeamScenario } from "./team-scenario";
import styles from "./demo.module.css";

const PLATFORM = { name: "百杰", role: "platform" } as const;
const roleLabels = {
  platform: "平台管理员",
  admin: "公司管理员",
  staff: "员工",
};

const scenarios = [
  {
    id: "import",
    label: "导入与整理",
    short: "名单导入",
    icon: ImportOutlined,
    viewer: ADMIN,
    group: "客户经营",
  },
  {
    id: "pool",
    label: "分配与领取",
    short: "公海领取",
    icon: TeamOutlined,
    viewer: STAFF,
  },
  {
    id: "follow-up",
    label: "跟进与提醒",
    short: "跟进提醒",
    icon: ScheduleOutlined,
    viewer: STAFF,
  },
  {
    id: "workflow",
    label: "审批与自动化",
    short: "审批流程",
    icon: BranchesOutlined,
    viewer: ADMIN,
  },
  {
    id: "template",
    label: "公司与模板",
    short: "公司模板",
    icon: ApartmentOutlined,
    viewer: PLATFORM,
    group: "业务搭建",
  },
  {
    id: "builder",
    label: "AI 建表",
    short: "AI 建表",
    icon: AiSparkIcon,
    viewer: ADMIN,
  },
  {
    id: "design",
    label: "字段与权限",
    short: "字段权限",
    icon: FormOutlined,
    viewer: ADMIN,
  },
  {
    id: "tables",
    label: "跨表关联",
    short: "跨表关联",
    icon: LinkOutlined,
    viewer: STAFF,
  },
  {
    id: "ai",
    label: "AI 问答与跟进",
    short: "AI 问答",
    icon: AiSparkIcon,
    viewer: STAFF,
    group: "销售协作",
  },
  {
    id: "writing",
    label: "AI 筛选与写作",
    short: "AI 写作",
    icon: FilterOutlined,
    viewer: STAFF,
  },
  {
    id: "daily",
    label: "今日建议与日报",
    short: "建议日报",
    icon: FileTextOutlined,
    viewer: STAFF,
  },
  {
    id: "team",
    label: "团队进展",
    short: "团队进展",
    icon: BarChartOutlined,
    viewer: ADMIN,
  },
] as const;
type ScenarioId = (typeof scenarios)[number]["id"];
const aliases: Partial<Record<ScenarioId, string>> = {
  builder: "ai",
  tables: "tables",
};
const questions = {
  "#try-ai": "today",
  "#try-ai-draft": "draft",
  "#try-ai-proposal": "proposal",
} as const;
function setFragment(hash: string) {
  if (window.location.hash !== hash)
    window.history.replaceState(window.history.state, "", hash);
}
function linkQuestion(selected: Question) {
  const entry = Object.entries(questions).find(
    ([, question]) => question === selected,
  );
  if (entry) setFragment(entry[0]);
}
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
  const [importedToPool, setImportedToPool] = useState<Lead[]>([]);
  const [tasks, setTasks] = useState(INITIAL_TASKS);
  const [report, setReport] = useState<Report>();
  const ai = useRef<AiExample>(null);
  const team = useRef<{ openReport: () => void }>(null);
  const shell = useRef<HTMLDivElement>(null);
  const [poolStage, setPoolStage] = useState<Stage>("pool");
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const vertical = useSyncExternalStore(
    subscribeLayout,
    () => window.matchMedia(SIDE_LAYOUT).matches,
    () => true,
  );
  const scenario = scenarios[active];

  const touch = useCallback(() => setTouched(true), []);

  useEffect(() => {
    function openLinkedScenario() {
      const hash = window.location.hash;
      const question = questions[hash as keyof typeof questions];
      const index = scenarios.findIndex(
        ({ id }) =>
          (question && id === "ai") ||
          hash === "#try-" + id ||
          (aliases[id] && hash === "#" + aliases[id]),
      );
      if (index < 0) return;
      if (question) {
        ai.current?.choose(question);
        if (question !== "today") touch();
      }
      setActive(index);
      tabRefs.current[index]?.focus({ preventScroll: true });
    }
    openLinkedScenario();
    window.addEventListener("hashchange", openLinkedScenario);
    return () => window.removeEventListener("hashchange", openLinkedScenario);
  }, [touch]);

  const select = (index: number, focus = false) => {
    const next = (index + scenarios.length) % scenarios.length;
    setFragment("#try-" + scenarios[next].id);
    setActive(next);
    if (focus) {
      tabRefs.current[next]?.focus({ preventScroll: true });
      if ((shell.current?.getBoundingClientRect().top ?? 0) < 68)
        shell.current?.scrollIntoView?.({ block: "start" });
    }
  };

  function openScenario(id: ScenarioId) {
    select(
      scenarios.findIndex((item) => item.id === id),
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
      End: scenarios.length - 1,
    };
    if (!(event.key in keys)) return;
    event.preventDefault();
    select(keys[event.key], true);
  };

  const reset = () => {
    setResetKey((key) => key + 1);
    if (scenario.id === "ai") linkQuestion("today");
    setImportedToPool([]);
    setTasks(INITIAL_TASKS);
    setReport(undefined);
    setPoolStage("pool");
    setTouched(false);
    tabRefs.current[active]?.focus({ preventScroll: true });
  };

  const openFollowUps = () => openScenario("follow-up");
  const panels = {
    import: (
      <ImportScenario
        onTouch={touch}
        onImported={setImportedToPool}
        onOpenPool={openImportedLeads}
      />
    ),
    pool: (
      <PoolScenario
        onTouch={touch}
        importedToPool={importedToPool}
        onSchedule={scheduleTask}
        onOpenFollowUps={openFollowUps}
        tab={scenario.id === "pool" ? poolStage : "pool"}
        onStageChange={setPoolStage}
      />
    ),
    "follow-up": (
      <FollowUpScenario
        tasks={tasks}
        onComplete={completeTask}
        onSchedule={scheduleTask}
        onTouch={touch}
      />
    ),
    workflow: (
      <WorkflowScenario
        onTouch={touch}
        onSchedule={scheduleTask}
        onOpenFollowUps={openFollowUps}
      />
    ),
    template: <TemplateScenario onTouch={touch} />,
    builder: <BuilderPreview onTouch={touch} />,
    design: <DesignScenario onTouch={touch} />,
    tables: <TablePreview onTouch={touch} />,
    ai: (
      <AiScenario
        ref={ai}
        onQuestion={linkQuestion}
        tasks={tasks}
        onSchedule={scheduleTask}
        onOpenFollowUps={openFollowUps}
        onTouch={touch}
      />
    ),
    writing: <SalesAiScenario onTouch={touch} />,
    daily: (
      <DailyScenario
        tasks={tasks}
        onTouch={touch}
        onSave={setReport}
        onOpenFollowUps={openFollowUps}
        onOpenTeam={() => {
          team.current?.openReport();
          openScenario("team");
        }}
      />
    ),
    team: <TeamScenario ref={team} onTouch={touch} reportText={report} />,
  } satisfies Record<ScenarioId, React.ReactNode>;

  return (
    <div className={styles.demo} ref={shell}>
      {/* Put fragment targets above the controls, including on repeat clicks. */}
      {scenarios.map(({ id }) => (
        <span key={id} id={"try-" + id} className={styles.target} aria-hidden />
      ))}
      {[
        ...Object.values(aliases),
        ...Object.keys(questions)
          .filter((key) => key !== "#try-ai")
          .map((key) => key.slice(1)),
      ].map((id) => (
        <span id={id} key={id} className={styles.target} aria-hidden />
      ))}
      <div
        role="tablist"
        aria-label="使用场景"
        aria-orientation={vertical ? "vertical" : "horizontal"}
        className={styles.tabs}
      >
        {scenarios.map((item, index) => (
          <div key={item.id} role="presentation">
            {"group" in item && (
              <span className={styles.group}>{item.group}</span>
            )}
            <button
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              id={"scenario-tab-" + item.id}
              type="button"
              role="tab"
              aria-label={item.label}
              aria-selected={index === active}
              aria-controls={"scenario-panel-" + item.id}
              tabIndex={index === active ? 0 : -1}
              className={styles.tab}
              onClick={() => select(index)}
              onKeyDown={onKeyDown}
            >
              <item.icon aria-hidden />
              <span className={styles.tabLabel}>{item.label}</span>
              <span className={styles.shortLabel}>{item.short}</span>
            </button>
          </div>
        ))}
      </div>
      <div className={styles.window}>
        <div className={styles.windowBar}>
          <span className={styles.windowBrand}>
            <LogoMark className={styles.windowMark} />
            {scenario.viewer === PLATFORM ? "百杰管理中心" : DEMO_COMPANY}
          </span>
          <span className={styles.windowPath}>{scenario.label}</span>
          <span className={styles.windowUser}>
            <span className={styles.avatar} aria-hidden>
              {scenario.viewer.name[0]}
            </span>
            {scenario.viewer.name}
            <small>{roleLabels[scenario.viewer.role]}</small>
          </span>
        </div>
        <div className={styles.stage} key={resetKey}>
          {scenarios.map(({ id }, i) => (
            <section
              key={id}
              id={"scenario-panel-" + id}
              role="tabpanel"
              aria-labelledby={"scenario-tab-" + id}
              hidden={i !== active}
              className={styles.panel}
              data-wide={id === "builder" || id === "tables" || undefined}
            >
              {panels[id]}
            </section>
          ))}
        </div>
        <div className={styles.demoFoot}>
          <button
            type="button"
            className={styles.resetButton}
            onClick={reset}
            disabled={!touched}
          >
            <ReloadOutlined aria-hidden />
            重置演示
          </button>
          <button
            type="button"
            className={styles.nextButton}
            onClick={() => select(active + 1, true)}
          >
            {active === scenarios.length - 1 ? "回到起点" : "下一项"} ·{" "}
            {scenarios[(active + 1) % scenarios.length].label}{" "}
            <ArrowRightOutlined aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
