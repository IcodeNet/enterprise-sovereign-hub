import { useRef } from "react";
import { useDetailsDismiss } from "../hooks/useDismiss";
import styles from "../page.module.css";
import {
  type ModelChoice,
  type OnlineModelOption,
  modelChoiceLabel,
  modelFactLines,
  WHERE_ICON,
} from "../model/model-mode";

type Props = {
  choice: ModelChoice;
  models: OnlineModelOption[];
  onChoose: (choice: ModelChoice) => void;
};

/**
 * Header pill that shows which brain answers. Offline is the deterministic,
 * mock-data path; picking an online model sends the prompt, tools and recent
 * messages to that live model.
 */
export function ModelModePill({ choice, models, onChoose }: Props) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useDetailsDismiss(detailsRef);
  const options: Array<{ choice: ModelChoice; model?: OnlineModelOption }> = [
    { choice: { mode: "offline" } },
    ...models.map((model) => ({
      choice: { mode: "online" as const, model: model.id, label: model.label },
      model,
    })),
  ];

  function choose(next: ModelChoice, element: HTMLElement) {
    onChoose(next);
    element.closest("details")?.removeAttribute("open");
  }

  return (
    <details ref={detailsRef} className={styles.accessControl} data-testid="model-mode">
      <summary className={styles.modelPill} data-online={choice.mode === "online"}>
        <span className={styles.modelPillDot} aria-hidden="true" />
        {modelChoiceLabel(choice)}
      </summary>
      <div className={styles.accessPopover} role="group" aria-label="Choose the answering model">
        {options.map(({ choice: option, model }) => {
          const label = modelChoiceLabel(option);
          const selected = label === modelChoiceLabel(choice);
          const facts = model ? modelFactLines(model) : [];
          const cardId = `model-facts-${label.replace(/[^a-z0-9]+/gi, "-")}`;
          return (
            <div key={label} className={styles.modelOptionWrap}>
              <button
                type="button"
                className={styles.modelOption}
                aria-pressed={selected}
                aria-describedby={facts.length ? cardId : undefined}
                onClick={(event) => choose(option, event.currentTarget)}
              >
                <span className={styles.modelOptionName}>
                  {label}
                  {model?.facts ? (
                    <>
                      <span
                        className={styles.modelCostMark}
                        data-tier={model.facts.costTier}
                        aria-label={`Cost: ${model.facts.costTier}`}
                      >
                        {model.facts.costTier === "free" ? "Free" : model.facts.costTier}
                      </span>
                      <span
                        className={styles.modelWhereMark}
                        title={model.facts.runsWhere.label}
                        aria-label={`Runs: ${model.facts.runsWhere.kind}`}
                      >
                        {WHERE_ICON[model.facts.runsWhere.kind]}
                      </span>
                    </>
                  ) : null}
                </span>
                <span className={styles.modelOptionHelp}>
                  {option.mode === "offline"
                    ? "Mock customer data, no cloud model calls."
                    : "Sends the prompt, tools and recent messages to a live model."}
                </span>
              </button>
              {facts.length ? (
                <dl
                  id={cardId}
                  role="tooltip"
                  className={styles.modelFacts}
                  data-testid="model-facts"
                >
                  {facts.map((line) => (
                    <div key={line.label}>
                      <dt>{line.label}</dt>
                      <dd>{line.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          );
        })}
        {models.length === 0 ? (
          <p className={styles.modelOptionHelp} data-testid="model-mode-no-keys">
            No live models yet. Add OPENAI_API_KEY or the Azure OpenAI keys to the API and restart
            it.
          </p>
        ) : null}
      </div>
    </details>
  );
}
