"use client";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { EditOutlined } from "@ant-design/icons";
import { Modal } from "antd";
import { useRef } from "react";
import { WIDGETS } from "./dashboard-widget-library";
import type {
  DashboardCandidate,
  DashboardConfigurationIssue,
  DashboardWidgetDraft,
} from "./dashboard-types";
import styles from "./dashboard-configuration.module.css";

export function DashboardCanvas({
  candidates,
  widgets,
  selectedId,
  issues,
  onSelect,
  onIssue,
  onCopy,
  onDelete,
  onWidth,
  onMove,
}: {
  candidates: DashboardCandidate[];
  widgets: DashboardWidgetDraft[];
  selectedId?: string;
  issues: DashboardConfigurationIssue[];
  onSelect: (id: string) => void;
  onIssue: (id: string, path: string) => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
  onWidth: (id: string, width: DashboardWidgetDraft["width"]) => void;
  onMove: (from: number, to: number) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const widthControl = useRef<HTMLSelectElement>(null);
  const [modal, modalHolder] = Modal.useModal();
  const ids = widgets.map((widget) => widget.id);
  const index = selectedId ? ids.indexOf(selectedId) : -1;
  const selected = widgets[index];
  function dragEnd(event: DragEndEvent) {
    if (!event.over || event.active.id === event.over.id) return;
    const from = ids.indexOf(String(event.active.id));
    const to = ids.indexOf(String(event.over.id));
    if (from >= 0 && to >= 0) onMove(from, to);
  }
  return (
    <main className={styles.canvas} aria-label="工作台画布">
      {modalHolder}
      <div className={styles.canvasHeading}>
        <span>草稿画布</span>
        <small>选择组件调整宽度和顺序，也可拖动手柄排序</small>
        {selected ? (
          <div
            className={styles.selectionTools}
            role="group"
            aria-label={`${selected.title} 组件操作`}
          >
            <strong title={selected.title}>
              {String(index + 1).padStart(2, "0")} · {selected.title}
            </strong>
            <select
              ref={widthControl}
              aria-label={`组件宽度 ${selected.title}`}
              value={selected.width}
              onChange={(event) =>
                onWidth(
                  selected.id,
                  event.target.value as DashboardWidgetDraft["width"],
                )
              }
            >
              <option value="QUARTER">1/4 宽</option>
              <option value="HALF">1/2 宽</option>
              <option value="FULL">整行</option>
            </select>
            <button
              type="button"
              aria-label={`上移组件 ${selected.title}`}
              disabled={index === 0}
              onClick={() => onMove(index, index - 1)}
            >
              上移
            </button>
            <button
              type="button"
              aria-label={`下移组件 ${selected.title}`}
              disabled={index === widgets.length - 1}
              onClick={() => onMove(index, index + 1)}
            >
              下移
            </button>
            <button
              type="button"
              aria-label={`复制组件 ${selected.title}`}
              onClick={() => onCopy(selected.id)}
            >
              复制
            </button>
            <button
              type="button"
              data-danger
              aria-label={`删除组件 ${selected.title}`}
              aria-haspopup="dialog"
              onClick={() => {
                modal.confirm({
                  title: `从草稿移除「${selected.title}」？`,
                  content: "已发布的工作台会保持原样，直到下次发布。",
                  okText: "确认删除",
                  cancelText: "取消",
                  okButtonProps: { danger: true },
                  focusable: { autoFocusButton: "cancel" },
                  onOk: () => onDelete(selected.id),
                });
              }}
            >
              删除
            </button>
          </div>
        ) : null}
      </div>
      {widgets.length ? (
        <DndContext
          // dnd-kit falls back to a module-level counter for its generated ids
          // when DndContext has no id, so the server and the client number the
          // drag handles differently and React reports a hydration mismatch on
          // every designer load. An explicit id makes the ids deterministic.
          id="dashboard-canvas"
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={dragEnd}
        >
          <SortableContext items={ids} strategy={rectSortingStrategy}>
            <div className={styles.canvasGrid}>
              {widgets.map((widget, index) => (
                <WidgetCard
                  key={widget.id}
                  objectName={
                    candidates.find(
                      (item) => item.object.code === widget.objectCode,
                    )?.object.name
                  }
                  widget={widget}
                  index={index}
                  selected={selectedId === widget.id}
                  issues={issues.filter((issue) =>
                    issue.path.startsWith(`widgets[${index}]`),
                  )}
                  onSelect={(keyboard) => {
                    onSelect(widget.id);
                    if (keyboard) widthControl.current?.focus();
                  }}
                  onIssue={onIssue}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      ) : (
        <div className={styles.emptyCanvas}>
          打开「添加组件」，开始编排工作台。
        </div>
      )}
    </main>
  );
}
function WidgetCard({
  objectName,
  widget,
  index,
  selected,
  issues,
  onSelect,
  onIssue,
}: {
  objectName?: string;
  widget: DashboardWidgetDraft;
  index: number;
  selected: boolean;
  issues: DashboardConfigurationIssue[];
  onSelect: (keyboard: boolean) => void;
  onIssue: (id: string, path: string) => void;
}) {
  const { setNodeRef, attributes, listeners, transform, transition } =
    useSortable({ id: widget.id });
  const style = { transform: CSS.Transform.toString(transform), transition };
  return (
    <article
      ref={setNodeRef}
      style={style}
      className={`${styles.widgetCard} ${selected ? styles.widgetSelected : ""}`}
      data-width={widget.width}
      aria-label={`${widget.title} 组件`}
      onClick={() => onSelect(false)}
    >
      <div className={styles.widgetToolbar}>
        <button
          type="button"
          className={styles.dragHandle}
          aria-label={`拖动组件 ${widget.title}`}
          {...attributes}
          {...listeners}
        >
          ⠿
        </button>
        <span>{String(index + 1).padStart(2, "0")}</span>
        <button
          type="button"
          title="编辑属性"
          aria-pressed={selected}
          aria-label={`编辑组件 ${widget.title}`}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(event.detail === 0);
          }}
        >
          <EditOutlined aria-hidden />
        </button>
      </div>
      <h2>{widget.title}</h2>
      <p>
        {WIDGETS[widget.type].label} ·{" "}
        {objectName ?? (widget.objectCode ? "业务表不可用" : "尚未绑定业务表")}
        {objectName &&
        (widget.type === "TREND" ||
          widget.filters.some((item) => item.operator === "DASHBOARD_PERIOD"))
          ? " · 跟随时段"
          : null}
      </p>
      <WidgetSketch type={widget.type} />
      {issues.map((issue) => (
        <button
          key={`${issue.path}:${issue.message}`}
          type="button"
          className={styles.inlineIssue}
          aria-label={`查看问题 ${issue.message}`}
          onClick={(event) => {
            event.stopPropagation();
            onIssue(widget.id, issue.path);
          }}
        >
          上次校验：{issue.message}
        </button>
      ))}
    </article>
  );
}
/** A quiet sketch of what the component draws, so the canvas reads as a layout. */
function WidgetSketch({ type }: { type: DashboardWidgetDraft["type"] }) {
  return (
    <div className={styles.sketch} data-type={type} aria-hidden>
      {type === "METRIC" ? <span className={styles.sketchNumber} /> : null}
      {type === "STATUS_DISTRIBUTION" || type === "LEADERBOARD"
        ? [80, 56, 38, 22].map((width) => (
            <span
              key={width}
              className={styles.sketchBar}
              style={{ width: `${width}%` }}
            />
          ))
        : null}
      {type === "TREND" ? (
        <svg
          viewBox="0 0 100 32"
          preserveAspectRatio="none"
          className={styles.sketchLine}
        >
          <polyline points="0,26 18,20 34,22 52,12 70,15 86,6 100,9" />
        </svg>
      ) : null}
      {type === "RECORD_LIST"
        ? [0, 1, 2].map((row) => (
            <span key={row} className={styles.sketchRow} />
          ))
        : null}
    </div>
  );
}
