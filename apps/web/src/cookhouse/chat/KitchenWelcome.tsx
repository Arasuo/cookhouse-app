import { useGT } from "gt-react";
import { KitchenScene } from "../art/KitchenScene";
import { KitchenMark } from "../ui/KitchenMark";
import kitchen from "../ui/kitchen.module.css";
import styles from "./KitchenWelcome.module.css";

export function KitchenWelcome({ onSelect }: { onSelect: () => void }) {
  const gt = useGT();
  return (
    <div className={styles.intro}>
      <KitchenMark />
      <div className={kitchen.scene}>
        <KitchenScene
          coordinator={{ id: "head", name: gt`Head chef`, status: "idle" }}
          stations={[]}
          onSelect={onSelect}
        />
      </div>
    </div>
  );
}
