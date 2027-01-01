import { redirect } from "next/navigation";

// AgentPass browser sign-in was retired (it took a private key in a web form).
export default function AgentLoginPage() {
  redirect("/login");
}
