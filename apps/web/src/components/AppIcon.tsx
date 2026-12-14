import appIconUrl from "../../../../assets/icon.svg";

export function AppIcon({ className }: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={className} />;
}
