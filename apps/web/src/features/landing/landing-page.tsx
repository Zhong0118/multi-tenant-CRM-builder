import Link from "next/link";

import { FilingLinks } from "@/components/legal/filing-links";

import { BuilderPreview } from "./builder-preview";
import { COMPANY, FAQ, NAV_LINKS, START_STEPS } from "./content";
import { ProductDemo } from "./demo/product-demo";
import {
  AiSparkIcon,
  ArrowRightOutlined,
  PlayCircleOutlined,
  TableOutlined,
} from "./landing-icons";
import { LandingNav } from "./landing-nav";
import { LogoMark } from "./logo-mark";
import { RecordJourney } from "./record-journey";
import { TablePreview } from "./table-preview";
import { WorkspacePreview } from "./workspace-preview";
import styles from "./landing.module.css";

export function LandingPage() {
  return (
    <div className={styles.page} id="top">
      <a href="#main" className={styles.skip}>
        跳到正文
      </a>
      <LandingNav />
      <main id="main">
        <div className={styles.hero}>
          <div className={styles.container}>
            <header className={styles.intro}>
              <h1>
                让 CRM 适应<span>你的业务</span>
              </h1>
              <p>
                自定义业务表、权限和销售流程，
                <span>用 AI 筛选商机、整理沟通、安排跟进</span>
              </p>
              <div className={styles.actions}>
                <a href="#scenarios" className={styles.buttonPrimary}>
                  <PlayCircleOutlined aria-hidden /> 体验产品
                </a>
                <a href="#try-ai" className={styles.buttonSecondary}>
                  <AiSparkIcon aria-hidden /> 试试 AI 助手
                </a>
              </div>
            </header>
            <WorkspacePreview />
          </div>
        </div>
        <section
          id="tables"
          className={styles.feature}
          aria-labelledby="tables-title"
        >
          <div className={`${styles.container} ${styles.featureLayout}`}>
            <header className={styles.featureHeading}>
              <span className={styles.label}>
                <TableOutlined aria-hidden /> 业务表
              </span>
              <h2 id="tables-title">从一条商机，到一份合同</h2>
            </header>
            <div className={styles.example}>
              <TablePreview />
            </div>
            <div className={styles.copy}>
              <dl>
                <div>
                  <dt>自定义字段和视图</dt>
                  <dd>
                    给商机加上预计金额、成交日期和阶段。按负责人筛选，保存个人视图或由管理员共享给团队。
                  </dd>
                </div>
                <div>
                  <dt>按成员设置记录和字段权限</dt>
                  <dd>
                    让组长查看组员负责的商机，把预计金额等业务字段设为可编辑、只读或隐藏。
                  </dd>
                </div>
                <div>
                  <dt>跨表带入客户和金额</dt>
                  <dd>
                    选一条商机，查看合同预览。试着隐藏预计金额，看看这条自动化规则还能不能用。
                  </dd>
                </div>
              </dl>
              <a href="#try-import">
                试试导入客户名单 <ArrowRightOutlined aria-hidden />
              </a>
            </div>
          </div>
        </section>
        <section
          id="ai"
          className={`${styles.feature} ${styles.ai}`}
          aria-labelledby="ai-title"
        >
          <div className={`${styles.container} ${styles.featureLayout}`}>
            <header className={styles.featureHeading}>
              <span className={styles.label}>
                <AiSparkIcon aria-hidden /> AI 助手
              </span>
              <h2 id="ai-title">说出需求，AI 帮你建表</h2>
            </header>
            <div className={styles.example}>
              <BuilderPreview />
            </div>
            <div className={styles.copy}>
              <dl>
                <div>
                  <dt>建表和导入</dt>
                  <dd>
                    描述要管理的业务，预览表和字段。已有 Excel 名单时，可以让 AI
                    建议表头与字段的对应关系。
                  </dd>
                </div>
                <div>
                  <dt>筛选商机，查找待办</dt>
                  <dd>
                    在商机表旁说出金额和阶段条件，或直接问助手「我今天要跟进什么？」
                  </dd>
                </div>
                <div>
                  <dt>把沟通整理成下一步</dt>
                  <dd>
                    从沟通内容提取备注和跟进建议。助手只在授权范围内查询，创建跟进前会请你确认。
                  </dd>
                </div>
              </dl>
              <a href="#try-ai">
                体验 AI 跟进示例 <ArrowRightOutlined aria-hidden />
              </a>
            </div>
          </div>
        </section>
        <RecordJourney />
        <section
          id="scenarios"
          className={styles.section}
          aria-labelledby="scenarios-title"
        >
          <div className={styles.container}>
            <header className={styles.heading}>
              <h2 id="scenarios-title">用客户名单试试日常工作</h2>
              <p>无需登录。选择一个场景，直接操作示例数据。</p>
            </header>
            <ProductDemo />
          </div>
        </section>
        <section
          id="start"
          className={styles.start}
          aria-labelledby="start-title"
        >
          <div className={`${styles.container} ${styles.split}`}>
            <div>
              <h2 id="start-title">如何开通</h2>
              <p>
                已经收到邀请？
                <Link href="/login">
                  登录接受邀请 <ArrowRightOutlined aria-hidden />
                </Link>
              </p>
              <Link href="/register" className={styles.buttonPrimary}>
                创建账号 <ArrowRightOutlined aria-hidden />
              </Link>
            </div>
            <ol className={styles.steps}>
              {START_STEPS.map((step) => (
                <li key={step.title}>
                  <h3>{step.title}</h3>
                  <p>{step.detail}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section
          id="faq"
          className={styles.section}
          aria-labelledby="faq-title"
        >
          <div className={`${styles.container} ${styles.split}`}>
            <h2 id="faq-title">常见问题</h2>
            <div className={styles.faq}>
              {FAQ.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.container}>
          <div className={styles.footerTop}>
            <a
              href="#top"
              className={styles.brand}
              aria-label="百杰 CRM，回到顶部"
            >
              <LogoMark className={styles.brandMark} /> 百杰 CRM
            </a>
            <nav className={styles.footerNav} aria-label="页脚导航">
              {NAV_LINKS.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                </a>
              ))}
              <Link href="/login">登录</Link>
              <Link href="/register">创建账号</Link>
            </nav>
          </div>
          <div className={styles.footerBottom}>
            <small>
              © {new Date().getFullYear()} {COMPANY}
            </small>
            <FilingLinks />
          </div>
        </div>
      </footer>
    </div>
  );
}
