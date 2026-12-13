"use client";

import {
  ApartmentOutlined,
  BarChartOutlined,
  CloseOutlined,
  DashboardOutlined,
  FileTextOutlined,
  FormOutlined,
  FullscreenOutlined,
  ScheduleOutlined,
  TableOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from "@ant-design/icons";
import Image from "next/image";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { AiSparkIcon } from "@/components/icons/ai-spark-icon";

import admin from "./screens/admin.webp";
import assistant from "./screens/assistant.webp";
import employee from "./screens/employee.webp";
import details from "./screens/details.webp";
import designer from "./screens/designer.webp";
import platform from "./screens/platform.webp";
import records from "./screens/records.webp";
import activity from "./screens/record-detail.webp";
import styles from "./workspace-preview.module.css";

const views = [
  {
    label: "经营概览",
    icon: DashboardOutlined,
    image: admin,
    start: 0.16,
    alt: "销售运营工作台的团队待处理事项、预计成交趋势与商机阶段",
    description:
      "公司管理员先看团队逾期，再按统计时段查看商机趋势和负责人排行。",
  },
  {
    label: "商机列表",
    icon: TableOutlined,
    image: records,
    start: 0.2,
    alt: "跟单商机表按负责人、商机阶段和预计成交日筛选记录",
    description:
      "选好常用列和筛选条件，保存个人视图。管理员还能给团队配置共享视图。",
  },
  {
    label: "AI 助手",
    icon: AiSparkIcon,
    image: assistant,
    start: 1,
    alt: "在跟单商机表旁打开 AI 助手，输入按预计金额和阶段筛选的请求",
    description:
      "在当前业务表旁描述筛选条件，预览后再应用。图中问题尚未发送，正式使用需开通 AI。",
  },
  {
    label: "员工待办",
    icon: ScheduleOutlined,
    image: employee,
    start: 0.16,
    alt: "员工工作台的今日待办、跟进目标和需要关注的记录",
    description:
      "员工分开查看跟进与任务。点客户名查跟进记录，点任务名定位到要处理的那一项。",
  },
  {
    label: "记录动态",
    icon: FileTextOutlined,
    image: activity,
    start: 0.38,
    alt: "跟单商机详情中的沟通动态、跟进、关联记录、附件与自动化入口",
    description:
      "在同一条商机上回顾沟通、安排跟进、查找附件，顺着关联查看合同。",
  },
  {
    label: "数据分析",
    icon: BarChartOutlined,
    image: details,
    start: 1,
    alt: "近 30 天预计金额与组成金额的第 2 页商机明细",
    description: "从预计金额逐页查到具体商机。打开记录再返回，保留时段和页码。",
  },
  {
    label: "业务配置",
    icon: FormOutlined,
    image: designer,
    start: 0.32,
    alt: "跟单商机表的字段、表单顺序和员工端预览入口",
    description:
      "公司管理员调整字段和表单顺序，预览员工看到的内容，确认后发布。",
  },
  {
    label: "平台运营",
    icon: ApartmentOutlined,
    image: platform,
    start: 0.16,
    alt: "平台总览中的公司启用状态、首管邀请和服务配置",
    description:
      "点公司状态查看对应名单，跟进开通和暂停事项。平台身份不会自动获得公司的客户数据。",
  },
];

export function WorkspacePreview() {
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const view = views[active];

  // On phones, open on the relevant columns rather than the desktop sidebar.
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane || !dialog.current?.open) return;
    pane.scrollTop = 0;
    pane.scrollLeft = zoom ? pane.scrollWidth * view.start : 0;
  }, [zoom, view]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const last = views.length - 1;
    const next = new Map([
      ["ArrowLeft", active === 0 ? last : active - 1],
      ["ArrowRight", active === last ? 0 : active + 1],
      ["Home", 0],
      ["End", last],
    ]).get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  }

  const screenshot = (
    <Image
      key={view.label}
      src={view.image}
      alt={view.alt}
      width={2880}
      height={1800}
      className={styles.screenshot}
      unoptimized
      loading="lazy"
    />
  );

  return (
    <section className={styles.preview} id="product" aria-label="产品预览">
      <h2 className={styles.title}>看看团队每天用的工作区</h2>
      <div className={styles.tabs} role="tablist" aria-label="工作区实景">
        {views.map(({ label, icon: Icon }, i) => (
          <button
            type="button"
            role="tab"
            className={Icon === AiSparkIcon ? styles.assistant : undefined}
            id={`preview-tab-${i}`}
            key={label}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            aria-selected={active === i}
            aria-controls={`preview-view-${i}`}
            tabIndex={active === i ? 0 : -1}
            onClick={() => setActive(i)}
            onKeyDown={navigate}
          >
            <Icon aria-hidden />
            {label}
          </button>
        ))}
      </div>
      {views.map(({ label }, i) => (
        <div
          key={label}
          role="tabpanel"
          id={`preview-view-${i}`}
          aria-labelledby={`preview-tab-${i}`}
          hidden={i !== active}
        >
          {i === active && (
            <>
              <button
                type="button"
                className={styles.screen}
                aria-label={`放大查看${label}截图`}
                aria-haspopup="dialog"
                onClick={() => {
                  dialog.current?.showModal();
                  setZoom(window.matchMedia("(max-width: 1023px)").matches);
                }}
              >
                {screenshot}
                <span className={styles.expand}>
                  <FullscreenOutlined aria-hidden /> 放大查看
                </span>
              </button>
              <p className={styles.caption}>
                <span>实景截图 · 演示数据</span>
                {view.description}
              </p>
            </>
          )}
        </div>
      ))}
      <dialog
        ref={dialog}
        className={styles.dialog}
        aria-label={`${view.label}截图`}
        onClose={() => setZoom(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className={styles.tools}>
          <strong>{view.label}</strong>
          {zoom && <span className={styles.pan}>滑动查看</span>}
          <button type="button" onClick={() => setZoom(!zoom)}>
            {zoom ? (
              <ZoomOutOutlined aria-hidden />
            ) : (
              <ZoomInOutlined aria-hidden />
            )}
            {zoom ? "适应窗口" : "放大细节"}
          </button>
          <button
            type="button"
            aria-label="关闭截图"
            onClick={() => dialog.current?.close()}
          >
            <CloseOutlined aria-hidden />
          </button>
        </div>
        <div
          ref={viewport}
          className={styles.viewport}
          data-zoom={zoom || undefined}
          tabIndex={zoom ? 0 : undefined}
          role="group"
          aria-label={zoom ? "放大截图，可滚动查看" : "完整截图"}
        >
          {screenshot}
        </div>
      </dialog>
    </section>
  );
}
