import classNames from "classnames";
import Block from "components/services/widget/block";
import Container from "components/services/widget/container";
import { useTranslation } from "next-i18next/pages";
import { useEffect, useRef, useState } from "react";
import { FaPlay, FaRedoAlt, FaStop } from "react-icons/fa";

import { DEFAULT_ACTIONS, DEFAULT_CONFIRM, DEFAULT_REFRESH_INTERVAL, normalizeUnit, parseActions } from "./utils";

import useCurrentTime from "utils/hooks/use-current-time";
import { getURLSearchParams } from "utils/proxy/api-helpers";
import useWidgetAPI from "utils/proxy/use-widget-api";

const STATE_CLASSES = {
  active: "text-emerald-500",
  failed: "text-rose-500",
  inactive: "text-theme-500",
  activating: "text-amber-500",
  deactivating: "text-amber-500",
  reloading: "text-amber-500",
};

const ACTION_ICONS = {
  start: FaPlay,
  stop: FaStop,
  restart: FaRedoAlt,
};

// Restyle the shared Block for this widget only: label above the value, label in normal case, value
// in bold at the same size. Reusing Block keeps `fields`, highlighting and custom CSS working.
const BLOCK_CLASSES = classNames(
  "w-full [&_.service-block]:flex-col-reverse",
  "[&_.service-block-label]:normal-case [&_.service-block-label]:font-normal",
  "[&_.service-block-label]:tracking-normal [&_.service-block-label]:text-[15px]",
  "[&_.service-block-value]:font-bold [&_.service-block-value]:text-[15px]",
);

// Delay before the second status refresh: actions are queued (--no-block), the state follows shortly.
const FOLLOW_UP_REFRESH_MS = 2000;

function isDisabled(action, activeState) {
  if (action === "start") return activeState === "active";
  if (action === "stop") return activeState === "inactive" || activeState === "failed";
  return false;
}

export default function Component({ service }) {
  const { t } = useTranslation();
  const { widget } = service;

  const actions = parseActions(widget.actions, DEFAULT_ACTIONS);
  const confirmActions = parseActions(widget.confirm, DEFAULT_CONFIRM);
  const refreshInterval = Number(widget.refreshInterval) || DEFAULT_REFRESH_INTERVAL;
  const unit = normalizeUnit(widget.unit) ?? widget.unit;

  const { data, error, mutate } = useWidgetAPI(widget, "status", { refreshInterval });
  const now = useCurrentTime(refreshInterval);
  const [pending, setPending] = useState(null);
  const [actionError, setActionError] = useState(null);
  const followUp = useRef(null);

  useEffect(() => () => clearTimeout(followUp.current), []);

  async function runAction(action) {
    if (
      confirmActions.includes(action) &&
      !window.confirm(t("cockpit-systemd.confirm", { action: t(`cockpit-systemd.${action}`), unit }))
    ) {
      return;
    }

    setPending(action);
    try {
      const params = getURLSearchParams(widget, action);
      const response = await fetch(`/api/services/proxy?${params.toString()}`, { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (response.ok && result.ok) {
        setActionError(null);
      } else {
        setActionError(result.error || `HTTP ${response.status}`);
      }
    } catch (e) {
      setActionError(e.message);
    } finally {
      setPending(null);
      mutate();
      clearTimeout(followUp.current);
      followUp.current = setTimeout(() => mutate(), FOLLOW_UP_REFRESH_MS);
    }
  }

  if (error) {
    return <Container service={service} error={error} />;
  }

  let statusValue;
  let subStateValue;
  let sinceValue;
  if (data) {
    if (data.loadState === "not-found") {
      statusValue = t("cockpit-systemd.not_found");
      subStateValue = "-";
      sinceValue = "-";
    } else {
      statusValue = (
        <span className={STATE_CLASSES[data.activeState] ?? "text-theme-500"}>
          {t(`cockpit-systemd.${data.activeState}`, { defaultValue: data.activeState })}
        </span>
      );
      subStateValue = data.subState;
      sinceValue =
        data.since && now
          ? t("common.duration", { value: Math.max(0, Math.round((now - Date.parse(data.since)) / 1000)) })
          : "-";
    }
  }

  return (
    <>
      <div className={BLOCK_CLASSES}>
        <Container service={service}>
          <Block label="cockpit-systemd.status" value={statusValue} />
          <Block label="cockpit-systemd.substate" value={subStateValue} />
          <Block label="cockpit-systemd.since" value={sinceValue} />
        </Container>
      </div>
      {actions.length > 0 && (
        <div className="flex flex-col w-full px-1 pb-1">
          <div className="flex flex-row w-full gap-1">
            {actions.map((action) => {
              const Icon = ACTION_ICONS[action];
              const disabled =
                !data || data.loadState === "not-found" || pending !== null || isDisabled(action, data.activeState);
              return (
                <button
                  key={action}
                  type="button"
                  disabled={disabled}
                  onClick={() => runAction(action)}
                  title={t(`cockpit-systemd.${action}`)}
                  className={classNames(
                    "flex-1 flex flex-row items-center justify-center gap-1.5 rounded-sm p-1 text-sm",
                    "bg-theme-200/50 dark:bg-theme-900/20 text-theme-700 dark:text-theme-200",
                    disabled ? "opacity-50 cursor-not-allowed" : "hover:bg-theme-300/50 dark:hover:bg-theme-700/50",
                  )}
                >
                  {pending === action ? (
                    <span
                      data-testid="cockpit-systemd-spinner"
                      className="w-3 h-3 border-2 border-current border-solid rounded-full animate-spin border-t-transparent"
                    />
                  ) : (
                    <Icon className="w-3 h-3" />
                  )}
                  <span>{t(`cockpit-systemd.${action}`)}</span>
                </button>
              );
            })}
          </div>
          {actionError && (
            <div role="alert" className="mt-1 text-xs text-rose-500 break-words">
              {actionError}
            </div>
          )}
        </div>
      )}
    </>
  );
}
