import { useEffect } from "react";
import { useLocation } from "wouter";

export default function CsvImportReview() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    setLocation("/net-worth");
  }, [setLocation]);

  return null;
}
