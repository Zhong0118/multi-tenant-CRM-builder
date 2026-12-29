import { useQuery } from "@tanstack/react-query";
import { Select } from "antd";
import { memberGroupsApi } from "@/features/members/member-groups-api";
import styles from "./calls-page.module.css";

export function TelephonyGroupFilter({
  tenantCode,
  admin,
  groups,
  value,
  onChange,
}: {
  tenantCode: string;
  admin: boolean;
  groups?: { id: string; name: string }[];
  value?: string;
  onChange: (value?: string) => void;
}) {
  const company = useQuery({
    queryKey: ["workspace", tenantCode, "member-groups"],
    queryFn: () => memberGroupsApi.list(tenantCode),
    enabled: admin,
  });
  const choices = admin ? company.data?.items : groups;
  if (!choices?.length && !value) return null;
  return (
    <Select
      aria-label="按小组筛选"
      allowClear
      showSearch={{ optionFilterProp: "label" }}
      placeholder="全部小组"
      className={styles.filter}
      popupMatchSelectWidth={false}
      value={value}
      onChange={onChange}
      options={choices?.map((g) => ({ value: g.id, label: g.name }))}
    />
  );
}
