import { Button, Tooltip } from "@heroui/react";

export default function ReaderToolbarButton({ label, children, ...buttonProps }) {
  return (
    <Tooltip delay={0}>
      <Button className="nextflux-toolbar-button" aria-label={label} variant="ghost" isIconOnly size="sm" {...buttonProps}>
        {children}
      </Button>
      <Tooltip.Content showArrow><Tooltip.Arrow />{label}</Tooltip.Content>
    </Tooltip>
  );
}
