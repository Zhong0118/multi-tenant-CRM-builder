import { InfoCircleOutlined } from "@ant-design/icons";
import { Button, Tooltip } from "antd";
import {
  TABLE_EMPLOYEE_PRESETS,
  tableEmployeePresetAccess,
  type TableEmployeePreset,
  type TablePlan,
} from "@crm/contracts";
import styles from "./table-builder.module.css";

const names: Record<TableEmployeePreset, string> = {
  CLOSED: "暂不开放",
  CREATE_OWN: "可新建，只看和改自己负责的",
  READ_ALL_UPDATE_OWN: "可新建、查看全部，只改自己负责的",
};

function describe(preset: TableEmployeePreset) {
  const access = tableEmployeePresetAccess(preset);
  const scope = { NONE: "无", OWN: "本人负责", ALL: "全部" };
  return [
    access.canCreate ? "可新建" : "不可新建",
    "查看范围 " + scope[access.readScope],
    "修改范围 " + scope[access.updateScope],
    access.fieldAccess === "EDIT" ? "全部字段可编辑" : "全部字段隐藏",
  ];
}

/** What employees get once applied; the parts that open up are tinted. */
function Effect({
  table,
  preset,
}: {
  table: TablePlan;
  preset: TableEmployeePreset;
}) {
  const id = `preset-effect-${table.id}`;
  if (preset === "CLOSED") {
    const title = table.fields.find((f) => f.id === table.titleFieldId)?.label;
    const required = table.fields.filter(
      (f) => f.required && f.id !== table.titleFieldId,
    ).length;
    return (
      <p id={id} className={styles.effect}>
        员工无法访问 · 标题字段{title && `「${title}」`}
        {required > 0 && `及另外 ${required} 个必填字段`}对员工隐藏，暂不能发布
      </p>
    );
  }
  const before = describe("CLOSED");
  return (
    <p id={id} className={styles.effect}>
      应用后 ·{" "}
      {describe(preset).map((part, i) => (
        <span key={i} data-changed={part !== before[i] || undefined}>
          {i > 0 ? " · " : ""}
          {part}
        </span>
      ))}
    </p>
  );
}

export function EmployeePresets({
  tables,
  selections,
  batchTables,
  onSelect,
}: {
  tables: TablePlan[];
  selections: Record<string, TableEmployeePreset>;
  batchTables: TablePlan[];
  onSelect: (ids: string[], preset: TableEmployeePreset) => void;
}) {
  const closed = tables.filter((t) => selections[t.id] === "CLOSED").length;
  return (
    <section
      className={styles.section}
      id="employee-presets"
      tabIndex={-1}
      aria-label="确认员工权限"
    >
      <h2 className={styles.presetsTitle}>
        确认员工权限
        <Tooltip title="所选权限随草稿保存，发布后生效。所有预设均关闭删除、导入和导出。">
          <button
            type="button"
            className={styles.info}
            aria-label="所选权限随草稿保存，发布后生效。所有预设均关闭删除、导入和导出。"
          >
            <InfoCircleOutlined aria-hidden />
          </button>
        </Tooltip>
      </h2>
      <p aria-live="polite" className={styles.accessSummary}>
        {closed
          ? `${closed} 张表暂不开放，可先保存草稿。整组发布前需在此选择权限，或稍后在各表配置标题和必填字段权限。`
          : "权限随草稿保存，整组检查并确认发布后生效。"}
      </p>
      {batchTables.length > 1 && (
        <div className={styles.batch}>
          <div id="batch-access">
            <strong>{batchTables.map((t) => t.name).join("、")}</strong>
            <p>{describe("CREATE_OWN").join(" · ")}</p>
          </div>
          <Button
            aria-describedby="batch-access"
            onClick={() =>
              onSelect(
                batchTables.map((t) => t.id),
                "CREATE_OWN",
              )
            }
          >
            将这 {batchTables.length} 张表设为仅本人
          </Button>
        </div>
      )}
      {tables.map((table) => {
        const recommendations = [
          ...new Set(table.employeeIntent.map((i) => i.recommendation)),
        ];
        const recommendation =
          recommendations.length === 1 ? recommendations[0] : null;
        const preset = selections[table.id];
        return (
          <div key={table.id} className={styles.preset}>
            <span className={styles.presetLabel}>
              <label htmlFor={`preset-${table.id}`}>
                {table.name}的员工权限
              </label>
              {table.employeeIntent.length > 0 && (
                <Tooltip
                  title={table.employeeIntent
                    .map((intent) => `需求：${intent.request}`)
                    .join("\n")}
                >
                  <button
                    type="button"
                    className={styles.info}
                    aria-label={table.employeeIntent
                      .map((intent) => `需求：${intent.request}`)
                      .join("；")}
                  >
                    <InfoCircleOutlined aria-hidden />
                  </button>
                </Tooltip>
              )}
            </span>
            <select
              id={`preset-${table.id}`}
              aria-describedby={`preset-effect-${table.id}`}
              value={preset}
              onChange={(e) =>
                onSelect([table.id], e.target.value as TableEmployeePreset)
              }
            >
              {TABLE_EMPLOYEE_PRESETS.map((key) => (
                <option value={key} key={key}>
                  {names[key]}
                  {key === recommendation && key !== "CLOSED"
                    ? "（根据描述推荐）"
                    : ""}
                </option>
              ))}
            </select>
            {recommendation &&
              recommendation !== "CLOSED" &&
              recommendation !== preset && (
                <Button onClick={() => onSelect([table.id], recommendation)}>
                  采用推荐 · {names[recommendation]}
                </Button>
              )}
            <Effect table={table} preset={preset} />
          </div>
        );
      })}
    </section>
  );
}
