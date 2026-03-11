export default function Background() {
  return (
    <div
      className="pointer-events-none absolute inset-0 -z-10 bg-cover bg-center bg-no-repeat"
      style={{ backgroundImage: "url('/tropical-background.png')" }}
      aria-hidden
    />
  );
}