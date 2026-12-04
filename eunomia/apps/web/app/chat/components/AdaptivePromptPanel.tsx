import styles from "../page.module.css";
import type { AdaptivePrompt } from "../model/adaptive-prompts";

type Props = {
  prompts: AdaptivePrompt[];
  disabled: boolean;
  onPick: (prompt: string) => void;
};

/**
 * Suggestion pills turn one click into one follow-up turn. They sit directly
 * above the composer so the next thing to ask is where the customer is already
 * looking.
 */
export function AdaptivePromptPanel({ prompts, disabled, onPick }: Props) {
  if (prompts.length === 0) return null;

  return (
    <section className={styles.adaptivePanel} data-testid="adaptive-prompt-panel">
      <h2 className={styles.adaptiveTitle}>Try a question</h2>
      <div className={styles.hintRow}>
        {prompts.map((prompt) => (
          <button
            key={prompt.id}
            type="button"
            onClick={() => onPick(prompt.prompt)}
            disabled={disabled}
            className="eu-chip"
            title={prompt.prompt}
            data-testid={prompt.id}
          >
            {prompt.label}
          </button>
        ))}
      </div>
    </section>
  );
}
