import { Button, Spinner } from "@heroui/react";
import { useTranslation } from "react-i18next";

export default function SaveFormButtons({ form, loading, onClose }) {
  const { t } = useTranslation();
  return (
    <>
      <Button variant="tertiary" onPress={onClose} fullWidth>{t("common.cancel")}</Button>
      <Button type="submit" form={form} isPending={loading} fullWidth>
        {loading && <Spinner color="current" size="sm" />}
        {t("common.save")}
      </Button>
    </>
  );
}
