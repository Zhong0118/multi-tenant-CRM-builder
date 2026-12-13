"use client";

import { useId, useRef, useState } from "react";
import {
  FIELD_ACCESS_LABELS,
  FIELD_TYPE_LABELS,
} from "@/features/objects/object-types";
import { OPPORTUNITIES, STAFF } from "./demo-data";
import styles from "./demo.module.css";
import design from "./design-scenario.module.css";

const types = {
  TEXT: { name: "送样地点", input: "text" },
  NUMBER: { name: "送样数量", input: "number" },
  DATE: { name: "送样日期", input: "date" },
};
const permissions = ["EDIT", "READ_ONLY", "HIDDEN"] as const;
const opportunity = OPPORTUNITIES.find((item) => item.owner === STAFF.name)!;

interface Field {
  name: string;
  type: keyof typeof types;
  access: (typeof permissions)[number];
}

export function DesignScenario({ onTouch }: { onTouch: () => void }) {
  const [draft, setDraft] = useState<Field>({
    name: types.TEXT.name,
    type: "TEXT",
    access: "EDIT",
  });
  const [live, setLive] = useState<Field>();
  const [value, setValue] = useState("");
  const errorId = useId();
  const preview = useRef<HTMLDivElement>(null);
  const name = draft.name.trim();
  const error = !name
    ? "请输入字段名称"
    : ["客户名称", "采购项目"].includes(name)
      ? "已有同名字段，请换个名称"
      : "";
  const changed = live?.name !== name || live.access !== draft.access;

  function update(patch: Partial<Field>) {
    setDraft({ ...draft, ...patch });
    onTouch();
  }

  return (
    <div className={styles.scenario}>
      <header className={styles.head}>
        <div>
          <h3>给跟单商机加一列</h3>
          <p className={styles.meta}>设置员工权限，发布后看看周航能填什么。</p>
        </div>
        <span className={styles.chip} data-tone={changed ? undefined : "ok"}>
          {changed ? "草稿待发布" : "已发布"}
        </span>
      </header>
      <div className={design.columns}>
        <form
          className={design.editor}
          onSubmit={(event) => {
            event.preventDefault();
            if (error || !changed) return;
            setLive({ ...draft, name });
            onTouch();
            preview.current?.focus();
          }}
        >
          <div className={design.fields}>
            <label>
              字段名称
              <input
                value={draft.name}
                maxLength={100}
                aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                onChange={(event) => update({ name: event.target.value })}
              />
            </label>
            <label>
              字段类型
              <select
                value={draft.type}
                disabled={!!live}
                onChange={(event) => {
                  const type = event.target.value as Field["type"];
                  update({
                    type,
                    name:
                      draft.name === types[draft.type].name
                        ? types[type].name
                        : draft.name,
                  });
                }}
              >
                {Object.keys(types).map((type) => (
                  <option key={type} value={type}>
                    {FIELD_TYPE_LABELS[type as Field["type"]]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {error && (
            <p id={errorId} role="alert" className={design.error}>
              {error}
            </p>
          )}
          <div>
            <p>员工默认权限</p>
            <div
              role="group"
              aria-label="员工默认权限"
              className={styles.segmented}
            >
              {permissions.map((access) => (
                <button
                  key={access}
                  type="button"
                  aria-pressed={draft.access === access}
                  onClick={() => update({ access })}
                >
                  {FIELD_ACCESS_LABELS[access]}
                </button>
              ))}
            </div>
          </div>
          <div className={design.publish}>
            <button
              type="submit"
              className={styles.primary}
              disabled={!!error || !changed}
            >
              模拟发布
            </button>
            <p className={styles.meta}>发布后字段类型锁定</p>
          </div>
        </form>
        <div
          ref={preview}
          tabIndex={-1}
          role="group"
          aria-label="员工表单"
          className={design.preview}
        >
          <div className={styles.head}>
            <strong>{STAFF.name}的商机表单</strong>
            <span className={styles.meta}>员工视角 · 已发布版本</span>
          </div>
          <dl>
            <div>
              <dt>客户名称</dt>
              <dd>{opportunity.customer}</dd>
            </div>
            <div>
              <dt>采购项目</dt>
              <dd>{opportunity.item}</dd>
            </div>
          </dl>
          {live && live.access !== "HIDDEN" && (
            <label className={styles.fadeIn}>
              {live.name}
              <input
                type={types[live.type].input}
                value={value}
                placeholder={live.access === "EDIT" ? "试着填写" : "未填写"}
                readOnly={live.access === "READ_ONLY"}
                onChange={(event) => {
                  setValue(event.target.value);
                  onTouch();
                }}
              />
            </label>
          )}
          <p className={styles.status} role="status">
            {live && changed
              ? "这里仍是已发布的表单。重新发布后，员工才能看到改动。"
              : !live
                ? "发布前，员工仍使用原来的表单。"
                : live.access === "HIDDEN"
                  ? "已隐藏，周航看不到这一列。"
                  : live.access === "READ_ONLY"
                    ? "已设为只读，周航不能修改。"
                    : "周航可以填写这一列。试试改成只读再发布。"}
          </p>
        </div>
      </div>
    </div>
  );
}
