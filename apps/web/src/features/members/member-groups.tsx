"use client";

import { EllipsisOutlined, PlusOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Dropdown,
  Form,
  Input,
  Modal,
  Select,
  Table,
} from "antd";
import Link from "next/link";
import { useRef, useState } from "react";

import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { EmptyState } from "@/components/workbench/empty-state";
import { InfoTip } from "@/components/workbench/info-tip";
import { toApiError } from "@/lib/api/api-error";

import {
  memberGroupsApi,
  type MemberGroup,
  type MemberGroupInput,
  type MemberGroupsApi,
} from "./member-groups-api";
import { MemberGroupReporting } from "./member-group-reporting";
import styles from "./members.module.css";

export function MemberGroups({
  tenantCode,
  api = memberGroupsApi,
}: {
  tenantCode: string;
  api?: MemberGroupsApi;
}) {
  const client = useQueryClient();
  const [form] = Form.useForm<MemberGroupInput>();
  const [editing, setEditing] = useState<MemberGroup | "new">();
  const [removing, setRemoving] = useState<MemberGroup>();
  const opener = useRef<HTMLElement>(null);
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState<string>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lines, setLines] = useState<MemberGroup["reportingLines"]>([]);
  const groups = useQuery({
    queryKey: ["workspace", tenantCode, "member-groups"],
    queryFn: () => api.list(tenantCode),
    staleTime: 30_000,
  });
  const items = groups.data?.items ?? [];
  const members = groups.data?.members ?? [];
  const [managers, setManagers] = useState<MemberGroup["telephonyManagers"]>(
    [],
  );
  const roots = items.filter((g) => !g.parentId);
  const children = new Map<string, MemberGroup[]>();
  for (const g of items)
    if (g.parentId) {
      const list = children.get(g.parentId) ?? [];
      list.push(g);
      children.set(g.parentId, list);
    }
  const rows = roots.flatMap((g) => [g, ...(children.get(g.id) ?? [])]);
  const employees = members.filter(
    (m) => m.role === "EMPLOYEE" && m.status === "ACTIVE",
  );
  const ungrouped = employees.filter((m) => !m.groupId).length;
  const leaderOf = (group: MemberGroup) =>
    members.find((member) => member.id === group.leaderMemberId);
  const leaderName = (group: MemberGroup) => {
    const leader = leaderOf(group);
    return leader ? (
      `${leader.displayName}${leader.status !== "ACTIVE" ? "（已停用）" : ""}`
    ) : (
      <span className={styles.muted}>未设置</span>
    );
  };
  // A parent counts its subgroups too, so an empty one does not read as unused.
  const headcount = (group: MemberGroup) => {
    const subgroups = children.get(group.id) ?? [];
    const own = group.memberIds.length;
    const total = subgroups.reduce((sum, g) => sum + g.memberIds.length, own);
    const reporting = group.reportingLines?.length ?? 0;
    const detail = [
      ...(subgroups.length
        ? [`${subgroups.length} 个下级小组`, `直属 ${own} 人`]
        : []),
      ...(reporting ? [`${reporting} 人有主管`] : []),
    ].join(" · ");
    return (
      <span className={styles.headcount}>
        <span>
          {subgroups.length ? "共 " : ""}
          {total} 人
        </span>
        {detail ? <span className={styles.muted}>{detail}</span> : null}
      </span>
    );
  };
  const activeGroup = editing && editing !== "new" ? editing : undefined;
  const selected = new Set(selectedIds);
  const groupMembers = members.filter(
    (member) => selected.has(member.id) && member.role === "EMPLOYEE",
  );
  const previous = new Map(
    activeGroup?.reportingLines?.map((line) => [
      line.memberId,
      line.supervisorMemberId,
    ]),
  );
  const linesChanged =
    lines.length !== previous.size ||
    lines.some(
      (line) => previous.get(line.memberId) !== line.supervisorMemberId,
    );
  const refresh = () => {
    for (const key of [
      "telephony-runtime",
      "telephony-members",
      "telephony-calls",
    ])
      void client.invalidateQueries({ queryKey: [key, tenantCode] });
    void client.invalidateQueries({
      queryKey: ["workspace", tenantCode, "member-groups"],
    });
    void client.invalidateQueries({
      queryKey: ["workspace", tenantCode, "members"],
    });
  };
  const showError = (caught: unknown) => {
    const apiError = toApiError(caught);
    setError(`${apiError.message}（请求编号：${apiError.requestId}）`);
  };
  const save = useMutation({
    mutationFn: (input: MemberGroupInput) =>
      activeGroup
        ? api.update(tenantCode, activeGroup.id, {
            ...input,
            expectedVersion: activeGroup.version,
          })
        : api.create(tenantCode, input),
    onMutate: () => {
      setError(undefined);
      setFeedback(undefined);
    },
    onError: showError,
    onSuccess: () => {
      setEditing(undefined);
      setFeedback("小组已保存，立即生效");
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (group: MemberGroup) =>
      api.remove(tenantCode, group.id, group.version),
    onMutate: () => {
      setError(undefined);
      setFeedback(undefined);
    },
    onError: showError,
    onSuccess: () => {
      setRemoving(undefined);
      setFeedback("小组已解散，成员和业务记录已保留");
      refresh();
    },
  });
  function openEditor(group: MemberGroup | "new") {
    setError(undefined);
    setManagers(group === "new" ? [] : (group.telephonyManagers ?? []));
    setSelectedIds(group === "new" ? [] : group.memberIds);
    setLines(group === "new" ? [] : (group.reportingLines ?? []));
    form.resetFields();
    form.setFieldsValue(
      group === "new"
        ? { name: "", memberIds: [], leaderMemberId: null }
        : group,
    );
    setEditing(group);
  }

  return (
    <section className={styles.groupPanel} aria-label="小组管理">
      <div className={styles.groupHeader}>
        <p className={styles.groupSummary}>
          {groups.data
            ? `${items.length} 个小组 · ${ungrouped} 名在职员工未分组`
            : "小组"}
          <InfoTip label="小组说明">
            每位员工最多加入一个小组。编辑小组可指定组长和直属主管。查看本组记录需按业务表单独授权，上下级小组之间不会互相开放业务记录。
          </InfoTip>
        </p>
        <Button
          icon={<PlusOutlined aria-hidden />}
          onClick={(event) => {
            opener.current = event.currentTarget;
            openEditor("new");
          }}
          disabled={!groups.data || groups.isFetching}
        >
          新建小组
        </Button>
      </div>
      {feedback ? (
        <Alert
          type="success"
          showIcon
          title={feedback}
          className={styles.alert}
        />
      ) : null}
      {groups.error ? (
        <Alert
          type="error"
          showIcon
          title={`小组读取失败：${toApiError(groups.error).message}`}
          action={<Button onClick={() => void groups.refetch()}>重试</Button>}
        />
      ) : null}
      <Table<MemberGroup>
        rowKey="id"
        aria-label="小组列表"
        className={styles.table}
        dataSource={rows}
        loading={groups.isFetching}
        pagination={false}
        locale={{
          emptyText: (
            <EmptyState
              title={
                groups.error
                  ? "小组暂时无法读取"
                  : "还没有小组，创建后可分配员工和组长"
              }
            />
          ),
        }}
        columns={[
          {
            title: "小组",
            dataIndex: "name",
            className: styles.groupNameColumn,
            render: (_, group) => (
              <div
                className={group.parentId ? styles.childGroup : undefined}
                data-last={
                  group.parentId
                    ? children.get(group.parentId)?.at(-1) === group
                    : undefined
                }
              >
                <span
                  className={
                    children.has(group.id) ? styles.parentGroup : undefined
                  }
                >
                  {group.name}
                </span>
                {group.parentId ? (
                  <span className={styles.visuallyHidden}>
                    ，上级分组{" "}
                    {roots.find((g) => g.id === group.parentId)?.name}
                  </span>
                ) : null}
                <span className={styles.compactGroup}>
                  <span>组长 {leaderName(group)}</span>
                  {headcount(group)}
                </span>
              </div>
            ),
          },
          {
            title: "组长",
            key: "leader",
            width: 200,
            responsive: ["md"],
            render: (_, group) => leaderName(group),
          },
          {
            title: "成员",
            key: "count",
            width: 320,
            responsive: ["md"],
            render: (_, group) => headcount(group),
          },
          {
            title: <span className={styles.visuallyHidden}>操作</span>,
            key: "actions",
            width: 120,
            align: "right",
            render: (_, group) => {
              const leader = leaderOf(group);
              const hasChildren = children.has(group.id);
              return (
                <div className={styles.rowActions}>
                  <Button
                    size="small"
                    onClick={(event) => {
                      opener.current = event.currentTarget;
                      openEditor(group);
                    }}
                  >
                    编辑
                  </Button>
                  <Dropdown
                    trigger={["click"]}
                    placement="bottomRight"
                    menu={{
                      items: [
                        ...(leader?.status === "ACTIVE" &&
                        leader.role === "EMPLOYEE"
                          ? [
                              {
                                key: "access",
                                label: (
                                  <Link
                                    href={`/workspace/${tenantCode}/members/${leader.id}/access`}
                                    aria-label={`设置${group.name}组长的访问权限`}
                                  >
                                    组长权限
                                  </Link>
                                ),
                              },
                              { type: "divider" as const },
                            ]
                          : []),
                        {
                          key: "remove",
                          // The reason stays readable without a pointer.
                          label: hasChildren
                            ? "解散（请先移出或解散子小组）"
                            : "解散",
                          danger: true,
                          disabled: hasChildren,
                          onClick: () => {
                            setError(undefined);
                            setRemoving(group);
                          },
                        },
                      ],
                    }}
                  >
                    <Button
                      type="text"
                      size="small"
                      aria-label={`更多操作 ${group.name}`}
                      icon={<EllipsisOutlined aria-hidden />}
                      onClick={(event) => {
                        opener.current = event.currentTarget;
                      }}
                    />
                  </Dropdown>
                </div>
              );
            },
          },
        ]}
      />
      <Drawer
        title={activeGroup ? "编辑小组" : "新建小组"}
        open={editing !== undefined}
        size={OVERLAY_SIZE.drawer}
        rootClassName={styles.accessDrawer}
        destroyOnHidden
        // Saving disables the focused button, so the drawer cannot restore focus itself.
        afterOpenChange={(open) => {
          if (!open) opener.current?.focus();
        }}
        onClose={() => {
          if (!save.isPending) setEditing(undefined);
        }}
        closable={!save.isPending && { placement: "end" }}
        keyboard={!save.isPending}
        mask={{ closable: !save.isPending }}
        footer={
          <div className={styles.drawerActions}>
            <Button
              disabled={save.isPending}
              onClick={() => setEditing(undefined)}
            >
              取消
            </Button>
            <Button
              type="primary"
              loading={save.isPending}
              disabled={save.isPending}
              onClick={() => form.submit()}
            >
              保存小组
            </Button>
          </div>
        }
      >
        {error ? (
          <Alert type="error" showIcon title={error} className={styles.alert} />
        ) : null}
        <Form<MemberGroupInput>
          form={form}
          layout="vertical"
          className={styles.groupForm}
          disabled={save.isPending}
          onFinish={(values) =>
            save.mutate({
              name: values.name.trim(),
              memberIds: values.memberIds ?? [],
              leaderMemberId: values.leaderMemberId ?? null,
              ...((values.parentId ?? null) !==
                (activeGroup?.parentId ?? null) && {
                parentId: values.parentId ?? null,
              }),
              ...(managers !== activeGroup?.telephonyManagers &&
              (managers.length || activeGroup?.telephonyManagers?.length)
                ? { telephonyManagers: managers }
                : {}),
              ...(linesChanged && { reportingLines: lines }),
            })
          }
        >
          <section className={styles.formSection}>
            <h3>基本信息</h3>
            <div className={styles.formPair}>
              <Form.Item
                label="小组名称"
                name="name"
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: "请输入小组名称",
                  },
                ]}
              >
                <Input aria-label="小组名称" autoComplete="off" />
              </Form.Item>
              <Form.Item label="上级分组（可选，最多两层）" name="parentId">
                <Select
                  aria-label="上级分组"
                  allowClear
                  placeholder="无上级分组"
                  disabled={
                    save.isPending ||
                    (!!activeGroup && children.has(activeGroup.id))
                  }
                  options={roots
                    .filter((g) => g.id !== activeGroup?.id)
                    .map((g) => ({ label: g.name, value: g.id }))}
                />
              </Form.Item>
            </div>
          </section>
          <section className={styles.formSection}>
            <h3>
              成员与组长
              <InfoTip label="成员与组长说明">
                每位员工只能加入一个小组。其他小组的组长需先更换组长后才能移入。组长需为本组在职员工，业务表和列权限另行设置。
              </InfoTip>
            </h3>
            <p>保存即生效。调入的成员会退出原小组，原有上下级关系一并解除。</p>
            <Form.Item label="小组成员" name="memberIds">
              <Select
                aria-label="小组成员"
                mode="multiple"
                maxTagCount={5}
                showSearch={{ optionFilterProp: "label" }}
                placeholder="选择员工"
                onChange={(ids: string[]) => {
                  setSelectedIds(ids);
                  const remaining = new Set(ids);
                  setLines((lines) =>
                    lines.filter(
                      (line) =>
                        remaining.has(line.memberId) &&
                        remaining.has(line.supervisorMemberId),
                    ),
                  );
                  if (!ids.includes(form.getFieldValue("leaderMemberId")))
                    form.setFieldValue("leaderMemberId", null);
                }}
                options={members
                  .filter(
                    (member) =>
                      member.role === "EMPLOYEE" &&
                      (member.status === "ACTIVE" ||
                        activeGroup?.memberIds.includes(member.id)),
                  )
                  .map((member) => {
                    const group = items.find(
                      (item) => item.id === member.groupId,
                    );
                    const otherGroup = group && group.id !== activeGroup?.id;
                    const otherLeader =
                      otherGroup && group.leaderMemberId === member.id;
                    return {
                      value: member.id,
                      label: `${member.displayName}${member.status !== "ACTIVE" ? "（已停用）" : ""}${otherGroup ? ` · ${group.name}${otherLeader ? "组长（需先更换）" : ""}` : ""}`,
                      disabled: Boolean(otherLeader),
                    };
                  })}
              />
            </Form.Item>
            <Form.Item
              label="组长"
              name="leaderMemberId"
              rules={[
                {
                  validator: (_, value) =>
                    !value ||
                    members.some(
                      (member) =>
                        member.id === value &&
                        member.status === "ACTIVE" &&
                        member.role === "EMPLOYEE" &&
                        selectedIds.includes(member.id),
                    )
                      ? Promise.resolve()
                      : Promise.reject(new Error("请选择在职员工担任组长")),
                },
              ]}
            >
              <Select
                aria-label="组长"
                placeholder="暂无组长，可稍后指定"
                allowClear
                options={groupMembers.map((member) => ({
                  value: member.id,
                  label: `${member.displayName}${member.status !== "ACTIVE" ? "（已停用）" : ""}`,
                  disabled: member.status !== "ACTIVE",
                }))}
              />
            </Form.Item>
          </section>
          <section className={styles.formSection}>
            <h3>
              汇报与外呼主管
              <InfoTip label="外呼二级主管说明">
                外呼二级主管可查看本组及子组的外呼统计与只读坐席。授权生效后起算，不回溯历史，不改变业务表权限。
              </InfoTip>
            </h3>
            <p>只影响外呼统计、话单与录音的查看范围，业务表权限不变。</p>
            <MemberGroupReporting
              members={groupMembers.filter(
                (member) => member.status === "ACTIVE",
              )}
              lines={lines}
              onChange={setLines}
              disabled={save.isPending}
            />
            <Form.Item label="外呼二级主管">
              <Select
                aria-label="外呼二级主管"
                mode="multiple"
                showSearch={{ optionFilterProp: "label" }}
                placeholder="选择在职员工"
                value={managers.map((m) => m.memberId)}
                options={employees.map((m) => ({
                  label: m.displayName,
                  value: m.id,
                }))}
                onChange={(ids: string[]) =>
                  setManagers(
                    ids.map(
                      (memberId) =>
                        managers.find((m) => m.memberId === memberId) ?? {
                          memberId,
                          canViewRecordings: false,
                        },
                    ),
                  )
                }
              />
            </Form.Item>
            {managers.map((m) => (
              <div key={m.memberId} className={styles.managerReview}>
                <span>
                  {
                    members.find((member) => member.id === m.memberId)
                      ?.displayName
                  }
                </span>
                <Checkbox
                  checked={m.canViewRecordings}
                  onChange={(e) =>
                    setManagers(
                      managers.map((entry) =>
                        entry === m
                          ? { ...m, canViewRecordings: e.target.checked }
                          : entry,
                      ),
                    )
                  }
                >
                  允许查看授权通话录音与纪要
                </Checkbox>
              </div>
            ))}
          </section>
        </Form>
      </Drawer>
      <Modal
        open={Boolean(removing)}
        title={`解散${removing?.name ?? "小组"}？`}
        okText="确认解散"
        cancelText="取消"
        width={OVERLAY_SIZE.confirm}
        okButtonProps={{ danger: true, disabled: remove.isPending }}
        cancelButtonProps={{ disabled: remove.isPending }}
        confirmLoading={remove.isPending}
        // The menu item that opened this is gone by the time it closes.
        afterClose={() => opener.current?.focus()}
        onCancel={() => {
          if (!remove.isPending) setRemoving(undefined);
        }}
        onOk={() => {
          if (removing && !remove.isPending) remove.mutate(removing);
        }}
      >
        <p>
          成员账号和业务记录都会保留，成员变为未分组，组内汇报关系一并解除。原组长的本组查看权限将回退为仅本人负责。
        </p>
        {error ? <Alert type="error" showIcon title={error} /> : null}
      </Modal>
    </section>
  );
}
