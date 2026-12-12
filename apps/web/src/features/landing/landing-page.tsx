import Link from "next/link";

import { FilingLinks } from "@/components/legal/filing-links";

import { COMPANY, FAQ, NAV_LINKS, START_STEPS } from "./content";
import { ProductDemo } from "./demo/product-demo";
import { ArrowRightOutlined, PlayCircleOutlined } from "./landing-icons";
import { LandingNav } from "./landing-nav";
import { LogoMark } from "./logo-mark";
import { RecordJourney } from "./record-journey";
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
                自定义业务表、权限和流程，
                <span>从线索领取到成交，随时查看团队进展。</span>
              </p>
              <div className={styles.actions}>
                <a href="#scenarios" className={styles.buttonPrimary}>
                  <PlayCircleOutlined aria-hidden /> 体验产品
                </a>
                <a href="#start" className={styles.buttonSecondary}>
                  如何开通 <ArrowRightOutlined aria-hidden />
                </a>
              </div>
            </header>
            <WorkspacePreview />
          </div>
        </div>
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
