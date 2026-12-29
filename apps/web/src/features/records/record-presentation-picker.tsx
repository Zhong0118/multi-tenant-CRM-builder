import {
  AppstoreOutlined,
  CalendarOutlined,
  DownOutlined,
  FileImageOutlined,
  LayoutOutlined,
  ProjectOutlined,
  TableOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Select, type MenuProps } from "antd";
import type { PublishedFieldView } from "@/features/objects/object-types";
import { calendarDate } from "@/lib/format/due";
import type {
  RecordDisplayPrefs,
  RecordPresentation,
} from "./record-display-prefs";
import type { RecordQuery } from "./record-query-state";
import styles from "./record-list.module.css";

const layouts = {
  table: { label: "表格", icon: <TableOutlined /> },
  gallery: { label: "画册", icon: <AppstoreOutlined /> },
  split: { label: "分栏", icon: <LayoutOutlined /> },
  board: { label: "看板", icon: <ProjectOutlined /> },
  calendar: { label: "日历", icon: <CalendarOutlined /> },
};

// A grouped presentation narrows the result on the server. Keep it in the
// URL for paging and detail navigation, separate from member display prefs.
export function RecordPresentationPicker({
  mode,
  group,
  fields,
  covers,
  cover,
  timeZone,
  onGroup,
  onChange,
}: {
  mode: RecordPresentation;
  group: RecordQuery["group"];
  fields: PublishedFieldView[];
  covers: PublishedFieldView[];
  cover?: PublishedFieldView;
  timeZone: string;
  onGroup: (group: RecordQuery["group"]) => void;
  onChange: (prefs: Partial<RecordDisplayPrefs>) => void;
}) {
  const options = fields.filter((f) => f.type === "SINGLE_SELECT");
  const dates = fields.filter(
    (f) => f.type === "DATE" || f.type === "DATETIME",
  );
  const current = group ? (group.groupMonth ? "calendar" : "board") : mode;
  const source = group ? (group.groupMonth ? dates : options) : covers;
  const label = group
    ? group.groupMonth
      ? "日历日期字段"
      : "看板分组字段"
    : "画册封面字段";
  const items: MenuProps["items"] = (
    Object.keys(layouts) as (keyof typeof layouts)[]
  ).flatMap((key) => {
    if (
      (key === "board" && !options.length) ||
      (key === "calendar" && !dates.length)
    )
      return [];
    return [
      {
        key,
        ...layouts[key],
        onClick: () => {
          if (key === current) return;
          if (key === "board") onGroup({ groupField: options[0].fieldKey });
          else if (key === "calendar")
            onGroup({
              groupField: dates[0].fieldKey,
              groupMonth: calendarDate(new Date(), timeZone).slice(0, 7),
            });
          else {
            onChange({ presentation: key });
            if (group) onGroup(undefined);
          }
        },
      },
    ];
  });

  return (
    <>
      <Dropdown trigger={["click"]} menu={{ selectedKeys: [current], items }}>
        <Button
          type="text"
          aria-label={`切换展示方式，当前${layouts[current].label}`}
          icon={layouts[current].icon}
        >
          {layouts[current].label}
          <DownOutlined className={styles.caret} />
        </Button>
      </Dropdown>
      {group || (mode !== "table" && covers.length > 1) ? (
        <Select
          className={styles.presentationField}
          aria-label={label}
          prefix={
            group ? group.groupMonth ? "日期" : "分组" : <FileImageOutlined />
          }
          value={group?.groupField ?? cover?.fieldKey}
          onChange={(key: string) =>
            group
              ? onGroup({ groupField: key, groupMonth: group.groupMonth })
              : onChange({ coverField: key })
          }
          popupMatchSelectWidth={false}
          options={source.map(({ fieldKey, label }) => ({
            value: fieldKey,
            label,
          }))}
        />
      ) : null}
    </>
  );
}
