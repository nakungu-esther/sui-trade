import { Card } from "@/components/ui/card";

export function EmptyModule({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="mx-auto max-w-3xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">{eyebrow}</p>
      <h1 className="mt-2 font-serif text-4xl text-foreground">{title}</h1>
      <Card className="mt-6 p-6">
        <p className="text-sm leading-6 text-muted-foreground">{description}</p>
      </Card>
    </div>
  );
}
