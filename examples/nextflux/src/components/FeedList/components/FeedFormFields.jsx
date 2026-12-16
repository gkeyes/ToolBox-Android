import { Button, Checkbox, Description, Input, Label, Link, ListBox, Select, TextArea, TextField } from "@heroui/react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

const ruleFields = [
  { name: "scraper_rules", label: "feed.feedScraperRules", anchor: "scraper-rules" },
  { name: "keeplist_rules", label: "feed.feedKeeplistRules", anchor: "feed-filtering-rules" },
  { name: "blocklist_rules", label: "feed.feedBlocklistRules", anchor: "feed-filtering-rules" },
  { name: "rewrite_rules", label: "feed.feedRewriteRules", anchor: "rewrite-rules", Control: TextArea },
];

export const emptyFeedOptions = {
  crawler: false,
  ...Object.fromEntries(ruleFields.map(({ name }) => [name, ""])),
};

export function FeedCategorySelect({ categories, value, onChange }) {
  const { t } = useTranslation();
  return (
    <Select isRequired variant="secondary" placeholder={t("feed.feedCategoryPlaceholder")}
      value={value} onChange={(key) => onChange(key == null ? "" : Number(key))}>
      <Label>{t("feed.feedCategory")}</Label>
      <Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
      <Select.Popover className="nf-feed-picker">
        <ListBox>
          {categories.map(({ id, title }) => (
            <ListBox.Item key={id} id={id} textValue={title}>
              <span>{title}</span><ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}

function FeedCheckbox({ name, label, form, update }) {
  const { t } = useTranslation();
  return (
    <Checkbox value={name} variant="secondary" isSelected={form[name]} onChange={(value) => update(name, value)}>
      <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
      <Checkbox.Content>
        <Label>{t(label)}</Label>
        <Description>{t(label + "Description")}</Description>
      </Checkbox.Content>
    </Checkbox>
  );
}

export function AdvancedFeedFields({ open, onOpenChange, form, setForm, showHideOption = false }) {
  const { t } = useTranslation();
  const update = (name, value) => setForm((current) => ({ ...current, [name]: value }));
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger asChild>
        <Button variant="outline" fullWidth className="nf-advanced-toggle flex justify-between rounded-field px-3 text-muted">
          {t("feed.advancedOptions")}
          <ChevronDown className={"size-4 transition-transform duration-[var(--ds-dur-spatial)] ease-[var(--ds-ease-spatial)]" + (open ? " rotate-180" : "")} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-visible">
        <div className="flex flex-col gap-4 pt-2">
          {ruleFields.map(({ name, label, anchor, Control = Input }) => (
            <TextField key={name} name={name} variant="secondary">
              <Label>
                <Link className="no-underline hover:underline" href={"https://miniflux.app/docs/rules.html#" + anchor} target="_blank">
                  {t(label)}<Link.Icon />
                </Link>
              </Label>
              <Control placeholder={t(label + "Placeholder")} value={form[name]} onChange={(event) => update(name, event.target.value)} />
            </TextField>
          ))}
          <FeedCheckbox name="crawler" label="feed.feedCrawler" form={form} update={update} />
          {showHideOption && <FeedCheckbox name="hide_globally" label="feed.feedHide" form={form} update={update} />}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
